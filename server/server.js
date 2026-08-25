#!/usr/bin/env node
/**
 * server.js — the operator's running process. Serves the ballot form,
 * accepts votes, persists the ledger to disk after every one.
 *
 * WHAT THIS FILE DOES NOT DO. It does not decide whether it's safe to put
 * on the open internet — no TLS, no rate limiting, no abuse handling,
 * nothing that turns "runs on my laptop for a test" into "reachable by
 * strangers." That is a real, separate decision (hosting, a domain,
 * HTTPS, who operates it) belonging to whoever runs a real round, not
 * something to bake in silently. This proves the LOOP closes: a voter
 * can cast a ballot through a form, an operator can close and tally the
 * round, and the resulting file is the exact same kind `web/verify.html`
 * already checks — same protocol, real network requests, no shortcuts —
 * running on localhost until someone deliberately decides to expose it.
 *
 * CONCURRENCY. Node runs one request handler at a time on its single
 * thread; nothing here awaits in the middle of reading the in-memory
 * ledger, mutating it, and re-serializing it, so two votes arriving at
 * the same instant cannot interleave and corrupt each other — the only
 * await is the disk write, which happens AFTER the in-memory mutation is
 * already complete and BEFORE the response is sent, so a voter is never
 * told "success" until it is actually durable on disk. That is real
 * safety, not an accident of never testing concurrent requests — see
 * test/server.test.js's concurrent-vote test.
 */
import { createServer } from "node:http";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Ledger } from "../src/ledger.js";
import { commitmentFor } from "../src/roll.js";
import { castBallot, checkReceipt, closeBallots, drawTieBreak, tallyRound, verifyRound } from "../src/budget.js";
import { publish, openPublished } from "../src/publish.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const LEDGER_PATH = process.env.CIVIC_BUDGET_LEDGER || join(HERE, "round.json");
const PORT = Number(process.env.PORT) || 8420;

/* ------------------------------------------------------------------ */
/* State: one ledger, loaded once, persisted after every mutation.    */
/* ------------------------------------------------------------------ */

export function loadLedger(path) {
  if (!existsSync(path)) {
    throw new Error(`no round at ${path} — run \`node server/setup-round.js\` first`);
  }
  const { ledger, note } = openPublished(readFileSync(path, "utf8"));
  return { ledger, note };
}

function persist(ledger, path, note) {
  writeFileSync(path, publish(ledger, { note }));
}

/* ------------------------------------------------------------------ */
/* Route handlers — pure functions of (ledger, input) so they're       */
/* testable without a real socket. server.js's HTTP wrapper below is   */
/* the only part that actually binds a port.                          */
/* ------------------------------------------------------------------ */

function findEntry(ledger, type) {
  return ledger.entries.find((e) => e.type === type);
}

/** GET /api/round — the public parameters a voter needs to fill in a ballot. */
export function getRoundInfo(ledger) {
  const commit = findEntry(ledger, "commit");
  const roll = findEntry(ledger, "roll");
  const closed = !!findEntry(ledger, "close");
  const tallied = !!findEntry(ledger, "result");
  if (!commit || !roll) throw new HttpError(500, "round is not fully committed");
  return {
    proposals: commit.data.proposals,
    budget: commit.data.budget,
    closesAt: commit.data.closesAt,
    rollCount: roll.data.count,
    ballotsCast: ledger.entries.filter((e) => e.type === "ballot").length,
    closed,
    tallied,
  };
}

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * POST /api/vote — cast one ballot. Everything castBallot() already
 * checks (on the roll, not already voted, voting still open, only real
 * proposals approved) is enforced by calling the real function, not a
 * reimplementation of its rules at the HTTP layer.
 */
export function handleVote(ledger, { voterId, token, approvals }) {
  if (typeof voterId !== "string" || !voterId.trim()) throw new HttpError(400, "voterId is required");
  if (typeof token !== "string" || !token.trim()) throw new HttpError(400, "token is required");
  if (!Array.isArray(approvals)) throw new HttpError(400, "approvals must be a list");

  const voterCommitment = commitmentFor(voterId, token);
  try {
    const { receipt } = castBallot(ledger, { voterCommitment, approvals });
    return { receipt };
  } catch (err) {
    // castBallot's own errors are already specific and safe to show a
    // voter ("already voted", "not on the roll") — just map them to 400
    // rather than a generic 500, so the form can display the real reason.
    throw new HttpError(400, err.message);
  }
}

/** GET /api/receipt/:receipt — a voter checking their own ballot. */
export function handleReceiptLookup(ledger, receipt) {
  return checkReceipt(ledger, receipt);
}

/**
 * POST /api/admin/close-and-tally — the operator ending the round: close
 * ballots, draw real tie-break entropy, tally both rules. One endpoint
 * rather than three, because these three steps have a required order and
 * exposing them separately just invites calling them out of order.
 *
 * NOT AUTHENTICATED. A real deployment puts this behind whatever access
 * control the operator already uses (it's a local admin script's job as
 * much as a route's) — it exists here so the loop can be exercised over
 * real HTTP, not because "no auth on the admin route" is a decision this
 * file is making on a real deployment's behalf.
 */
export async function handleCloseAndTally(ledger, anuImpl, nistImpl) {
  if (findEntry(ledger, "close")) throw new HttpError(400, "voting is already closed");
  closeBallots(ledger);
  // Passing undefined through lets drawTieBreak's own default parameters
  // (the real ANU/NIST implementations) take over when the server calls
  // this normally — anuImpl/nistImpl exist only so tests can supply
  // deterministic entropy instead of hitting the network, same pattern
  // as budget.test.js's fakeAnu/fakeNist.
  await drawTieBreak(ledger, anuImpl, nistImpl);
  tallyRound(ledger);
  return getRoundInfo(ledger);
}

/** GET /api/verify — replay the whole round from the current in-memory ledger. */
export function handleVerify(ledger) {
  return verifyRound(ledger);
}

/* ------------------------------------------------------------------ */
/* HTTP wiring — the only part that touches a real socket.            */
/* ------------------------------------------------------------------ */

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text) });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
      if (data.length > 1_000_000) { reject(new HttpError(413, "request too large")); req.destroy(); }
    });
    req.on("end", () => {
      if (!data) return resolve({});
      try { resolve(JSON.parse(data)); } catch { reject(new HttpError(400, "invalid JSON body")); }
    });
    req.on("error", reject);
  });
}

export function createApp(ledgerState, ledgerPath, { anuImpl, nistImpl } = {}) {
  return async function handler(req, res) {
    try {
      const url = new URL(req.url, "http://localhost");

      if (req.method === "GET" && url.pathname === "/") {
        const html = readFileSync(join(HERE, "ballot.html"), "utf8");
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        return res.end(html);
      }

      if (req.method === "GET" && url.pathname === "/api/round") {
        return sendJson(res, 200, getRoundInfo(ledgerState.ledger));
      }

      if (req.method === "POST" && url.pathname === "/api/vote") {
        const body = await readBody(req);
        const result = handleVote(ledgerState.ledger, body);
        persist(ledgerState.ledger, ledgerPath, ledgerState.note); // durable before responding
        return sendJson(res, 200, result);
      }

      if (req.method === "GET" && url.pathname.startsWith("/api/receipt/")) {
        const receipt = decodeURIComponent(url.pathname.slice("/api/receipt/".length));
        return sendJson(res, 200, handleReceiptLookup(ledgerState.ledger, receipt));
      }

      if (req.method === "POST" && url.pathname === "/api/admin/close-and-tally") {
        const result = await handleCloseAndTally(ledgerState.ledger, anuImpl, nistImpl);
        persist(ledgerState.ledger, ledgerPath, ledgerState.note);
        return sendJson(res, 200, result);
      }

      if (req.method === "GET" && url.pathname === "/api/verify") {
        return sendJson(res, 200, handleVerify(ledgerState.ledger));
      }

      return sendJson(res, 404, { error: "not found" });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500) console.error("server error:", err);
      return sendJson(res, status, { error: err.message });
    }
  };
}

const invokedDirectly = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

if (invokedDirectly) {
  const { ledger, note } = loadLedger(LEDGER_PATH);
  const ledgerState = { ledger, note };
  const server = createServer(createApp(ledgerState, LEDGER_PATH));
  server.listen(PORT, () => {
    console.log(`Maple Street budget round — http://localhost:${PORT}`);
    console.log(`Ledger: ${LEDGER_PATH}`);
    console.log(`${getRoundInfo(ledger).ballotsCast} ballots cast so far.`);
  });
}
