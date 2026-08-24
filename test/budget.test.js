import { test } from "node:test";
import assert from "node:assert/strict";
import { Ledger } from "../src/ledger.js";
import { canonicalStringify } from "../src/canonicalJson.js";
import { issueTokens, buildRoll, commitRoll, commitmentFor } from "../src/roll.js";
import {
  commitRound, castBallot, checkReceipt, closeBallots,
  drawTieBreak, tallyRound, verifyRound, deriveSeed,
} from "../src/budget.js";

const PROPOSALS = [
  { id: "benches", cost: 2000 },
  { id: "lighting", cost: 1500 },
  { id: "fence", cost: 1500 },
  { id: "garden", cost: 1500 },
  { id: "snacks", cost: 1500 },
];
const BUDGET = 5000;

// Deterministic stand-ins for the two real entropy sources, so the tests
// never touch the network and never depend on what the sky was doing.
const fakeAnu = () => Promise.resolve({ value: 4242, source: "anu-qrng" });
const fakeNist = () => Promise.resolve({ value: "ab".repeat(64), source: "nist-beacon" });

async function runRound({ voters = 40, dogPark = 22, shadowCompletion = false } = {}) {
  const ledger = new Ledger();
  const registrations = issueTokens(Array.from({ length: voters }, (_, i) => `household-${i}`));
  const roll = buildRoll(registrations);
  commitRoll(ledger, roll, { challengeClosesAt: "2026-09-07", challengeContact: "the secretary" });

  commitRound(ledger, { rollHash: roll.rollHash, proposals: PROPOSALS, budget: BUDGET, closesAt: "2026-09-21", shadowCompletion });

  const receipts = registrations.map((r, i) =>
    castBallot(ledger, {
      voterCommitment: commitmentFor(r.voterId, r.token),
      approvals: i < dogPark ? ["benches", "lighting", "fence"] : ["garden", "snacks"],
    }).receipt
  );

  closeBallots(ledger);
  await drawTieBreak(ledger, fakeAnu, fakeNist);
  tallyRound(ledger);
  return { ledger, roll, registrations, receipts };
}

/** Rebuild every hash from scratch, as a forger who knows how the chain works would. */
function rechain(ledger) {
  let prevHash = "0".repeat(64);
  ledger.entries.forEach((entry, i) => { entry.index = i; });
  for (const entry of ledger.entries) {
    entry.prevHash = prevHash;
    const { hash, ...content } = entry;
    entry.hash = ledger.sha256(canonicalStringify(content));
    prevHash = entry.hash;
  }
}

function clone(ledger) {
  const copy = new Ledger();
  copy.entries = JSON.parse(JSON.stringify(ledger.entries));
  return copy;
}

/* ------------------------------------------------------- happy path */

test("a full honest round verifies", async () => {
  const { ledger } = await runRound();
  const result = verifyRound(ledger);
  assert.equal(result.valid, true);
  assert.equal(result.reason, null);
});

test("a verified round reports turnout against the published roll", async () => {
  const { ledger } = await runRound({ voters: 40 });
  const result = verifyRound(ledger);
  assert.equal(result.ballotCount, 40);
  assert.equal(result.rollCount, 40);
  assert.equal(result.turnout, 1);
});

test("the round records both rules, and the binding one is what the money follows", async () => {
  const { ledger } = await runRound();
  const result = ledger.entries.find((e) => e.type === "result");
  assert.deepEqual(result.data.binding.funded.sort(), ["benches", "fence", "lighting"]);
  // Lighting and fence are tied, as are garden and snacks; which of each
  // pair the shadow rule funds is settled by the drawn seed, so assert the
  // shape rather than the accident. See tally.test.js.
  const shadow = result.data.shadow.funded;
  assert.equal(shadow.filter((id) => ["benches", "lighting", "fence"].includes(id)).length, 1);
  assert.equal(shadow.filter((id) => ["garden", "snacks"].includes(id)).length, 1);
  assert.equal(result.data.comparison.agree, false);
});

test("the shadow completion flag is committed up front, not chosen at tally time", async () => {
  const { ledger } = await runRound({ shadowCompletion: true });
  const commit = ledger.entries.find((e) => e.type === "commit");
  assert.equal(commit.data.shadowCompletion, true);
  assert.equal(verifyRound(ledger).valid, true);
});

/* ------------------------------------------------------ commit step */

test("a round cannot be committed without a real roll hash", () => {
  assert.throws(
    () => commitRound(new Ledger(), { rollHash: "not-a-hash", proposals: PROPOSALS, budget: BUDGET, closesAt: "x" }),
    /rollHash must be the sha256 hex/
  );
});

test("a round where nothing could possibly be funded is refused before publication", () => {
  assert.throws(
    () => commitRound(new Ledger(), {
      rollHash: "a".repeat(64),
      proposals: [{ id: "moon", cost: 10000 }],
      budget: 100,
      closesAt: "x",
    }),
    /every proposal costs more than the entire budget/
  );
});

test("a round with no close time is refused", () => {
  assert.throws(
    () => commitRound(new Ledger(), { rollHash: "a".repeat(64), proposals: PROPOSALS, budget: BUDGET, closesAt: "" }),
    /closesAt/
  );
});

/* -------------------------------------------------------- vote step */

test("a ballot from someone not on the roll is refused at cast time", async () => {
  const ledger = new Ledger();
  const roll = buildRoll(issueTokens(["a", "b"]));
  commitRoll(ledger, roll, { challengeClosesAt: "x", challengeContact: "y" });
  commitRound(ledger, { rollHash: roll.rollHash, proposals: PROPOSALS, budget: BUDGET, closesAt: "x" });
  assert.throws(
    () => castBallot(ledger, { voterCommitment: "f".repeat(64), approvals: ["benches"] }),
    /not on the published roll/
  );
});

test("the same voter cannot cast twice", async () => {
  const ledger = new Ledger();
  const regs = issueTokens(["a", "b"]);
  const roll = buildRoll(regs);
  commitRoll(ledger, roll, { challengeClosesAt: "x", challengeContact: "y" });
  commitRound(ledger, { rollHash: roll.rollHash, proposals: PROPOSALS, budget: BUDGET, closesAt: "x" });
  const commitment = commitmentFor(regs[0].voterId, regs[0].token);
  castBallot(ledger, { voterCommitment: commitment, approvals: ["benches"] });
  assert.throws(() => castBallot(ledger, { voterCommitment: commitment, approvals: ["garden"] }), /already cast/);
});

test("a ballot approving a proposal not in this round is refused", async () => {
  const ledger = new Ledger();
  const regs = issueTokens(["a"]);
  const roll = buildRoll(regs);
  commitRoll(ledger, roll, { challengeClosesAt: "x", challengeContact: "y" });
  commitRound(ledger, { rollHash: roll.rollHash, proposals: PROPOSALS, budget: BUDGET, closesAt: "x" });
  assert.throws(
    () => castBallot(ledger, { voterCommitment: commitmentFor(regs[0].voterId, regs[0].token), approvals: ["a-different-round"] }),
    /not in this round/
  );
});

test("a ballot arriving after the close is refused", async () => {
  const ledger = new Ledger();
  const regs = issueTokens(["a", "b"]);
  const roll = buildRoll(regs);
  commitRoll(ledger, roll, { challengeClosesAt: "x", challengeContact: "y" });
  commitRound(ledger, { rollHash: roll.rollHash, proposals: PROPOSALS, budget: BUDGET, closesAt: "x" });
  castBallot(ledger, { voterCommitment: commitmentFor(regs[0].voterId, regs[0].token), approvals: ["benches"] });
  closeBallots(ledger);
  assert.throws(
    () => castBallot(ledger, { voterCommitment: commitmentFor(regs[1].voterId, regs[1].token), approvals: ["benches"] }),
    /voting has closed/
  );
});

test("approvals are recorded sorted, so two identical votes look identical", async () => {
  const ledger = new Ledger();
  const regs = issueTokens(["a", "b"]);
  const roll = buildRoll(regs);
  commitRoll(ledger, roll, { challengeClosesAt: "x", challengeContact: "y" });
  commitRound(ledger, { rollHash: roll.rollHash, proposals: PROPOSALS, budget: BUDGET, closesAt: "x" });
  const one = castBallot(ledger, { voterCommitment: commitmentFor(regs[0].voterId, regs[0].token), approvals: ["fence", "benches"] });
  const two = castBallot(ledger, { voterCommitment: commitmentFor(regs[1].voterId, regs[1].token), approvals: ["benches", "fence"] });
  assert.deepEqual(one.entry.data.approvals, two.entry.data.approvals);
});

test("a voter can find their own ballot from their receipt", async () => {
  const { ledger, receipts } = await runRound({ voters: 5, dogPark: 3 });
  const found = checkReceipt(ledger, receipts[0]);
  assert.equal(found.found, true);
  assert.deepEqual(found.approvals, ["benches", "fence", "lighting"]);
});

test("a receipt that was never issued finds nothing", async () => {
  const { ledger } = await runRound({ voters: 5, dogPark: 3 });
  assert.equal(checkReceipt(ledger, "0".repeat(64)).found, false);
});

/* ------------------------------------------------- ordering guards */

test("ballots cannot be closed twice", async () => {
  const { ledger } = await runRound({ voters: 5, dogPark: 3 });
  assert.throws(() => closeBallots(ledger), /already closed/);
});

test("entropy cannot be drawn before the close", async () => {
  const ledger = new Ledger();
  const roll = buildRoll(issueTokens(["a"]));
  commitRoll(ledger, roll, { challengeClosesAt: "x", challengeContact: "y" });
  commitRound(ledger, { rollHash: roll.rollHash, proposals: PROPOSALS, budget: BUDGET, closesAt: "x" });
  await assert.rejects(() => drawTieBreak(ledger, fakeAnu, fakeNist), /must be closed before/);
});

test("entropy cannot be drawn twice — no re-rolling for a nicer tie-break", async () => {
  const { ledger } = await runRound({ voters: 5, dogPark: 3 });
  await assert.rejects(() => drawTieBreak(ledger, fakeAnu, fakeNist), /already been drawn/);
});

test("a round cannot be tallied before the tie-break is drawn", async () => {
  const ledger = new Ledger();
  const regs = issueTokens(["a"]);
  const roll = buildRoll(regs);
  commitRoll(ledger, roll, { challengeClosesAt: "x", challengeContact: "y" });
  commitRound(ledger, { rollHash: roll.rollHash, proposals: PROPOSALS, budget: BUDGET, closesAt: "x" });
  castBallot(ledger, { voterCommitment: commitmentFor(regs[0].voterId, regs[0].token), approvals: ["benches"] });
  closeBallots(ledger);
  assert.throws(() => tallyRound(ledger), /must be drawn before tallying/);
});

test("a round cannot be tallied twice", async () => {
  const { ledger } = await runRound({ voters: 5, dogPark: 3 });
  assert.throws(() => tallyRound(ledger), /already been tallied/);
});

test("the tie-break seed is what the recorded raw entropy actually hashes to", async () => {
  const { ledger } = await runRound({ voters: 5, dogPark: 3 });
  const tb = ledger.entries.find((e) => e.type === "tiebreak");
  assert.equal(tb.data.seed, deriveSeed(tb.data.rawDraws, tb.data.nistDraw.value));
});

/* ----------------------------------------------- verification: gaps */

test("a ledger missing its roll does not verify", async () => {
  const { ledger } = await runRound({ voters: 5, dogPark: 3 });
  const copy = clone(ledger);
  copy.entries = copy.entries.filter((e) => e.type !== "roll");
  rechain(copy);
  const r = verifyRound(copy);
  assert.equal(r.valid, false);
  assert.match(r.reason, /no roll entry/);
});

test("a ledger missing its result does not verify", async () => {
  const { ledger } = await runRound({ voters: 5, dogPark: 3 });
  const copy = clone(ledger);
  copy.entries = copy.entries.filter((e) => e.type !== "result");
  rechain(copy);
  assert.match(verifyRound(copy).reason, /never tallied/);
});

/* ------------------------------------------ verification: tampering */

test("a naively edited ballot breaks the hash chain", async () => {
  const { ledger } = await runRound({ voters: 5, dogPark: 3 });
  const copy = clone(ledger);
  copy.entries.find((e) => e.type === "ballot").data.approvals = ["garden"];
  const r = verifyRound(copy);
  assert.equal(r.valid, false);
  assert.match(r.reason, /ledger tampered/);
});

test("an edited ballot with the chain rebuilt is still caught, by the frozen ballot set", async () => {
  const { ledger } = await runRound({ voters: 5, dogPark: 3 });
  const copy = clone(ledger);
  copy.entries.find((e) => e.type === "ballot").data.approvals = ["garden"];
  rechain(copy);
  const r = verifyRound(copy);
  assert.equal(r.valid, false);
  assert.match(r.reason, /do not match the ballot set that was frozen at close/);
});

test("a forged ballot from off the roll is caught even with the chain rebuilt", async () => {
  const { ledger } = await runRound({ voters: 5, dogPark: 3 });
  const copy = clone(ledger);
  const first = copy.entries.find((e) => e.type === "ballot");
  const forged = JSON.parse(JSON.stringify(first));
  forged.data.voterCommitment = "f".repeat(64);
  copy.entries.splice(first.index + 1, 0, forged);
  rechain(copy);
  const r = verifyRound(copy);
  assert.equal(r.valid, false);
  assert.match(r.reason, /not on the published roll/);
});

test("the same voter voting twice is caught even with the chain rebuilt", async () => {
  const { ledger } = await runRound({ voters: 5, dogPark: 3 });
  const copy = clone(ledger);
  const first = copy.entries.find((e) => e.type === "ballot");
  copy.entries.splice(first.index + 1, 0, JSON.parse(JSON.stringify(first)));
  rechain(copy);
  assert.match(verifyRound(copy).reason, /the same voter appears twice/);
});

test("a hand-written outcome is caught by re-running the rule on the ballots", async () => {
  const { ledger } = await runRound({ voters: 5, dogPark: 3 });
  const copy = clone(ledger);
  copy.entries.find((e) => e.type === "result").data.binding.funded = ["garden", "snacks"];
  rechain(copy);
  const r = verifyRound(copy);
  assert.equal(r.valid, false);
  assert.match(r.reason, /does not reproduce the recorded funded list/);
});

test("a doctored shadow result is caught too — the counterfactual is checked, not decorative", async () => {
  const { ledger } = await runRound({ voters: 5, dogPark: 3 });
  const copy = clone(ledger);
  copy.entries.find((e) => e.type === "result").data.shadow.funded = ["benches"];
  rechain(copy);
  assert.match(verifyRound(copy).reason, /shadow rule.*does not reproduce/s);
});

test("swapping in a different roll after the fact is caught", async () => {
  const { ledger } = await runRound({ voters: 5, dogPark: 3 });
  const copy = clone(ledger);
  const rollEntry = copy.entries.find((e) => e.type === "roll");
  rollEntry.data.commitments = [...rollEntry.data.commitments, "f".repeat(64)];
  rollEntry.data.count = rollEntry.data.commitments.length;
  rechain(copy);
  const r = verifyRound(copy);
  assert.equal(r.valid, false);
  assert.match(r.reason, /do not hash to its own recorded rollHash/);
});

test("re-hashing a swollen roll to match is caught by the round's own commitment", async () => {
  const { ledger } = await runRound({ voters: 5, dogPark: 3 });
  const copy = clone(ledger);
  const rollEntry = copy.entries.find((e) => e.type === "roll");
  const extended = [...rollEntry.data.commitments, "f".repeat(64)].sort();
  rollEntry.data.commitments = extended;
  rollEntry.data.count = extended.length;
  rollEntry.data.rollHash = copy.sha256(canonicalStringify(extended));
  rechain(copy);
  const r = verifyRound(copy);
  assert.equal(r.valid, false);
  assert.match(r.reason, /committed against a different roll/);
});

test("editing the budget after the fact is caught by the commitment hash", async () => {
  const { ledger } = await runRound({ voters: 5, dogPark: 3 });
  const copy = clone(ledger);
  copy.entries.find((e) => e.type === "commit").data.budget = 999999;
  rechain(copy);
  const r = verifyRound(copy);
  assert.equal(r.valid, false);
  assert.match(r.reason, /do not hash to its own recorded commitmentHash/);
});

test("substituting a friendlier tie-break seed is caught", async () => {
  const { ledger } = await runRound({ voters: 5, dogPark: 3 });
  const copy = clone(ledger);
  copy.entries.find((e) => e.type === "tiebreak").data.seed = 7;
  rechain(copy);
  const r = verifyRound(copy);
  assert.equal(r.valid, false);
  assert.match(r.reason, /not what the recorded raw entropy hashes to/);
});

test("verification points at the entry where the problem is, not just that there is one", async () => {
  const { ledger } = await runRound({ voters: 5, dogPark: 3 });
  const copy = clone(ledger);
  const first = copy.entries.find((e) => e.type === "ballot");
  const forged = JSON.parse(JSON.stringify(first));
  forged.data.voterCommitment = "f".repeat(64);
  copy.entries.splice(first.index + 1, 0, forged);
  rechain(copy);
  const r = verifyRound(copy);
  assert.equal(typeof r.at, "number", "a finding somebody can take to a meeting names the entry");
});
