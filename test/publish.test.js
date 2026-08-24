import { test } from "node:test";
import assert from "node:assert/strict";
import { Ledger } from "../src/ledger.js";
import { issueTokens, buildRoll, commitRoll, commitmentFor } from "../src/roll.js";
import { commitRound, castBallot, closeBallots, drawTieBreak, tallyRound, verifyRound } from "../src/budget.js";
import { publish, openPublished, FORMAT } from "../src/publish.js";

const PROPOSALS = [
  { id: "a", cost: 2000 },
  { id: "b", cost: 1500 },
  { id: "c", cost: 1500 },
];
const BUDGET = 4000;

const fakeAnu = () => Promise.resolve({ value: 4242, source: "anu-qrng" });
const fakeNist = () => Promise.resolve({ value: "ab".repeat(64), source: "nist-beacon" });

async function finishedRound(voters = 12) {
  const ledger = new Ledger();
  const registrations = issueTokens(Array.from({ length: voters }, (_, i) => `voter-${i}`));
  const roll = buildRoll(registrations);
  commitRoll(ledger, roll, { challengeClosesAt: "2026-09-07", challengeContact: "the secretary" });
  commitRound(ledger, { rollHash: roll.rollHash, proposals: PROPOSALS, budget: BUDGET, closesAt: "2026-09-21" });
  registrations.forEach((r, i) => {
    castBallot(ledger, {
      voterCommitment: commitmentFor(r.voterId, r.token),
      approvals: i % 2 === 0 ? ["a", "b"] : ["c"],
    });
  });
  closeBallots(ledger);
  await drawTieBreak(ledger, fakeAnu, fakeNist);
  tallyRound(ledger);
  return ledger;
}

/* ------------------------------------------------------- round trip */

test("a published round survives the round trip and still verifies", async () => {
  const ledger = await finishedRound();
  const { ledger: reopened } = openPublished(publish(ledger));
  assert.equal(verifyRound(reopened).valid, true);
});

test("the published record carries every entry, in order", async () => {
  const ledger = await finishedRound();
  const { ledger: reopened } = openPublished(publish(ledger));
  assert.equal(reopened.entries.length, ledger.entries.length);
  assert.deepEqual(reopened.entries.map((e) => e.type), ledger.entries.map((e) => e.type));
});

test("the record is plain readable JSON, not an opaque blob", async () => {
  const text = publish(await finishedRound());
  const parsed = JSON.parse(text);
  assert.equal(parsed.format, FORMAT);
  assert.ok(Array.isArray(parsed.entries));
  assert.ok(text.includes("\n"), "a record a human can open in a text editor should be indented");
});

test("the publication timestamp is outside the chain and cannot change the verdict", async () => {
  const ledger = await finishedRound();
  const early = openPublished(publish(ledger, { publishedAt: "2020-01-01T00:00:00.000Z" }));
  const late = openPublished(publish(ledger, { publishedAt: "2099-01-01T00:00:00.000Z" }));
  assert.equal(verifyRound(early.ledger).valid, true);
  assert.equal(verifyRound(late.ledger).valid, true);
  assert.equal(early.publishedAt, "2020-01-01T00:00:00.000Z");
});

test("a note travels with the record without affecting verification", async () => {
  const ledger = await finishedRound();
  const opened = openPublished(publish(ledger, { note: "Maple Street, autumn round" }));
  assert.equal(opened.note, "Maple Street, autumn round");
  assert.equal(verifyRound(opened.ledger).valid, true);
});

/* -------------------------------------------- refusing to guess */

test("garbage is rejected as unreadable, not as tampering", () => {
  assert.throws(() => openPublished("this is not json at all"), /not valid JSON/);
});

test("a JSON file that is not a record is rejected by format", () => {
  assert.throws(() => openPublished(JSON.stringify({ hello: "world" })), /unrecognized record format/);
});

test("a record from a future format version is refused rather than half-read", () => {
  assert.throws(
    () => openPublished(JSON.stringify({ format: "civic-budget-record-v9", entries: [] })),
    /unrecognized record format/
  );
});

test("a record with no entries list is refused", () => {
  assert.throws(
    () => openPublished(JSON.stringify({ format: FORMAT, entries: "nope" })),
    /`entries` is missing or is not a list/
  );
});

test("an entry missing a required field names the entry and the field", () => {
  const broken = { format: FORMAT, entries: [{ index: 0, timestamp: "t", type: "commit", data: {}, prevHash: "0".repeat(64) }] };
  assert.throws(() => openPublished(JSON.stringify(broken)), /entry 0 is missing its `hash`/);
});

test("an entry whose hash is not a sha256 is refused", () => {
  const broken = {
    format: FORMAT,
    entries: [{ index: 0, timestamp: "t", type: "commit", data: {}, prevHash: "0".repeat(64), hash: "nope" }],
  };
  assert.throws(() => openPublished(JSON.stringify(broken)), /does not have a sha256 hash/);
});

/* ------------------------------------ opening is not vouching */

test("opening a TAMPERED record succeeds — it is verifyRound's job to object", async () => {
  const ledger = await finishedRound();
  const record = JSON.parse(publish(ledger));
  record.entries.find((e) => e.type === "ballot").data.approvals = ["c"];

  // This must not throw: "this is the wrong kind of file" and "this file has
  // been altered" are different findings, and reporting the first when the
  // second is true sends people looking for a fraud that isn't there.
  const opened = openPublished(JSON.stringify(record));
  const result = verifyRound(opened.ledger);
  assert.equal(result.valid, false);
  assert.match(result.reason, /ledger tampered/);
});

test("a record with entries but no round does not verify, and says so plainly", () => {
  const empty = { format: FORMAT, entries: [] };
  const { ledger } = openPublished(JSON.stringify(empty));
  const result = verifyRound(ledger);
  assert.equal(result.valid, false);
  assert.match(result.reason, /no roll entry/);
});
