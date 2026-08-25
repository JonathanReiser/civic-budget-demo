/**
 * server.js's route logic (getRoundInfo, handleVote, handleReceiptLookup,
 * handleCloseAndTally, handleVerify) is written as pure functions of
 * (ledger, input) precisely so it can be tested without binding a real
 * port — these tests call those functions directly. The one thing that
 * genuinely needs a real socket — that concurrent HTTP requests can't
 * corrupt the ledger — gets a real server on a real port, because that
 * claim is about Node's event loop and an actual file write race, and no
 * amount of calling functions directly proves anything about concurrent
 * REQUESTS specifically.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger } from "../src/ledger.js";
import { issueTokens, buildRoll, commitRoll } from "../src/roll.js";
import { commitRound } from "../src/budget.js";
import { publish, openPublished } from "../src/publish.js";
import {
  getRoundInfo, handleVote, handleReceiptLookup, handleCloseAndTally, handleVerify,
  HttpError, createApp, loadLedger,
} from "../server/server.js";

const PROPOSALS = [
  { id: "a", cost: 2000 }, { id: "b", cost: 1500 }, { id: "c", cost: 1500 },
];
const BUDGET = 4000;

// Deterministic stand-ins for the two real entropy sources, so this file
// stays fast and network-independent like the rest of `npm test` — only
// demo.js deliberately hits the real network.
const fakeAnu = () => Promise.resolve({ value: 4242, source: "anu-qrng" });
const fakeNist = () => Promise.resolve({ value: "ab".repeat(64), source: "nist-beacon" });

function freshLedger(voterCount = 6) {
  const ledger = new Ledger();
  const registrations = issueTokens(Array.from({ length: voterCount }, (_, i) => `voter-${i}`));
  const roll = buildRoll(registrations);
  commitRoll(ledger, roll, { challengeClosesAt: "2026-09-07", challengeContact: "the secretary" });
  commitRound(ledger, { rollHash: roll.rollHash, proposals: PROPOSALS, budget: BUDGET, closesAt: "2026-09-21" });
  return { ledger, registrations };
}

/* --------------------------------------------------------- getRoundInfo */

test("getRoundInfo reports the public parameters, not the roll itself", () => {
  const { ledger } = freshLedger(6);
  const info = getRoundInfo(ledger);
  assert.deepEqual(info.proposals, PROPOSALS);
  assert.equal(info.budget, BUDGET);
  assert.equal(info.rollCount, 6);
  assert.equal(info.ballotsCast, 0);
  assert.equal(info.closed, false);
  assert.equal(info.tallied, false);
  assert.ok(!("commitments" in info), "the roll's commitments must not be exposed to every visitor");
});

/* -------------------------------------------------------------- handleVote */

test("handleVote records a valid ballot and returns a receipt", () => {
  const { ledger, registrations } = freshLedger(3);
  const r = registrations[0];
  const result = handleVote(ledger, { voterId: r.voterId, token: r.token, approvals: ["a"] });
  assert.equal(typeof result.receipt, "string");
  assert.equal(getRoundInfo(ledger).ballotsCast, 1);
});

test("handleVote rejects a voter not on the roll with a 400, not a 500", () => {
  const { ledger } = freshLedger(3);
  assert.throws(
    () => handleVote(ledger, { voterId: "nobody", token: "x".repeat(40), approvals: ["a"] }),
    (err) => err instanceof HttpError && err.status === 400
  );
});

test("handleVote rejects a second vote from the same voter", () => {
  const { ledger, registrations } = freshLedger(3);
  const r = registrations[0];
  handleVote(ledger, { voterId: r.voterId, token: r.token, approvals: ["a"] });
  assert.throws(
    () => handleVote(ledger, { voterId: r.voterId, token: r.token, approvals: ["b"] }),
    /already cast/
  );
});

test("handleVote rejects a missing voterId, token, or approvals before touching the ledger", () => {
  const { ledger } = freshLedger(3);
  assert.throws(() => handleVote(ledger, { token: "x".repeat(40), approvals: [] }), /voterId is required/);
  assert.throws(() => handleVote(ledger, { voterId: "v", approvals: [] }), /token is required/);
  assert.throws(() => handleVote(ledger, { voterId: "v", token: "x".repeat(40) }), /approvals must be a list/);
});

/* --------------------------------------------------------- receipt lookup */

test("handleReceiptLookup finds a real receipt and reports what it approved", () => {
  const { ledger, registrations } = freshLedger(3);
  const r = registrations[0];
  const { receipt } = handleVote(ledger, { voterId: r.voterId, token: r.token, approvals: ["a", "b"] });
  const found = handleReceiptLookup(ledger, receipt);
  assert.equal(found.found, true);
  assert.deepEqual(found.approvals, ["a", "b"]);
});

test("handleReceiptLookup reports not found for a receipt that was never issued", () => {
  const { ledger } = freshLedger(3);
  assert.equal(handleReceiptLookup(ledger, "0".repeat(64)).found, false);
});

/* --------------------------------------------------- close, tally, verify */

test("handleCloseAndTally closes, draws entropy, and tallies in one call", async () => {
  const { ledger, registrations } = freshLedger(3);
  registrations.forEach((r, i) => {
    handleVote(ledger, { voterId: r.voterId, token: r.token, approvals: i < 2 ? ["a"] : ["b", "c"] });
  });
  const info = await handleCloseAndTally(ledger, fakeAnu, fakeNist);
  assert.equal(info.closed, true);
  assert.equal(info.tallied, true);
});

test("handleCloseAndTally refuses to close an already-closed round", async () => {
  const { ledger } = freshLedger(3);
  await handleCloseAndTally(ledger, fakeAnu, fakeNist);
  await assert.rejects(
    () => handleCloseAndTally(ledger, fakeAnu, fakeNist),
    (err) => err instanceof HttpError && /already closed/.test(err.message)
  );
});

test("handleVerify on a round run entirely through the route handlers passes verifyRound", async () => {
  const { ledger, registrations } = freshLedger(4);
  registrations.forEach((r, i) => {
    handleVote(ledger, { voterId: r.voterId, token: r.token, approvals: i % 2 === 0 ? ["a"] : ["b"] });
  });
  await handleCloseAndTally(ledger, fakeAnu, fakeNist);
  const result = handleVerify(ledger);
  assert.equal(result.valid, true);
});

test("a round run through the route handlers survives publish() and openPublished() and still verifies", async () => {
  // The actual end-to-end claim: not just "the in-memory ledger verifies"
  // but "what gets written to disk, verifies" — this is what
  // web/verify.html actually checks.
  const { ledger, registrations } = freshLedger(4);
  registrations.forEach((r, i) => {
    handleVote(ledger, { voterId: r.voterId, token: r.token, approvals: i % 2 === 0 ? ["a"] : ["b"] });
  });
  await handleCloseAndTally(ledger, fakeAnu, fakeNist);
  const { ledger: reloaded } = openPublished(publish(ledger));
  assert.equal(handleVerify(reloaded).valid, true);
});

/* ------------------------------------------------------------- loadLedger */

test("loadLedger refuses a path that does not exist, with a specific message", () => {
  assert.throws(() => loadLedger("/definitely/not/a/real/path.json"), /run `node server\/setup-round\.js` first/);
});

/* --------------------------------------------------------------- HTTP app */

async function withServer(ledger, note, fn) {
  const state = { ledger, note };
  const dir = mkdtempSync(join(tmpdir(), "cbd-"));
  const path = join(dir, "round.json");
  const server = createServer(createApp(state, path, { anuImpl: fakeAnu, nistImpl: fakeNist }));
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  try {
    await fn(`http://localhost:${port}`, state);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
}

test("GET / serves the ballot form", async () => {
  const { ledger } = freshLedger(2);
  await withServer(ledger, null, async (base) => {
    const res = await fetch(base + "/");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /text\/html/);
    const text = await res.text();
    assert.match(text, /Cast your ballot/);
  });
});

test("GET /api/round over real HTTP returns the same shape as the direct call", async () => {
  const { ledger } = freshLedger(2);
  await withServer(ledger, null, async (base) => {
    const res = await fetch(base + "/api/round");
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.rollCount, 2);
  });
});

test("an unknown route returns 404, not a crash", async () => {
  const { ledger } = freshLedger(2);
  await withServer(ledger, null, async (base) => {
    const res = await fetch(base + "/api/nonexistent");
    assert.equal(res.status, 404);
  });
});

test("POST /api/vote with a malformed body returns 400, not 500", async () => {
  const { ledger } = freshLedger(2);
  await withServer(ledger, null, async (base) => {
    const res = await fetch(base + "/api/vote", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{not json",
    });
    assert.equal(res.status, 400);
  });
});

test("concurrent real HTTP votes each get a unique receipt and none are lost", async () => {
  const { ledger, registrations } = freshLedger(8);
  await withServer(ledger, "concurrency test", async (base) => {
    const responses = await Promise.all(
      registrations.map((r) =>
        fetch(base + "/api/vote", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ voterId: r.voterId, token: r.token, approvals: ["a"] }),
        }).then((res) => res.json())
      )
    );
    const receipts = new Set(responses.map((r) => r.receipt));
    assert.equal(receipts.size, 8, "every concurrent vote must get its own unique receipt");
    for (const r of responses) assert.equal(typeof r.receipt, "string");

    const roundInfo = await fetch(base + "/api/round").then((res) => res.json());
    assert.equal(roundInfo.ballotsCast, 8, "no concurrent write should be lost");
  });
});

test("closing over real HTTP produces a round that verifies after publish/reopen", async () => {
  const { ledger, registrations } = freshLedger(4);
  await withServer(ledger, "http close test", async (base) => {
    for (let i = 0; i < registrations.length; i++) {
      const r = registrations[i];
      await fetch(base + "/api/vote", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ voterId: r.voterId, token: r.token, approvals: [i % 2 === 0 ? "a" : "b"] }),
      });
    }
    const closeRes = await fetch(base + "/api/admin/close-and-tally", { method: "POST" });
    assert.equal(closeRes.status, 200);

    const verifyRes = await fetch(base + "/api/verify");
    const verifyBody = await verifyRes.json();
    assert.equal(verifyBody.valid, true);

    const { ledger: reloaded } = openPublished(publish(ledger));
    assert.equal(handleVerify(reloaded).valid, true);
  });
});
