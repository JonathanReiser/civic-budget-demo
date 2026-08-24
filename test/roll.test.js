import { test } from "node:test";
import assert from "node:assert/strict";
import { Ledger } from "../src/ledger.js";
import { commitmentFor, issueTokens, buildRoll, isOnRoll, diffRolls, commitRoll } from "../src/roll.js";

const TOKEN_A = "a".repeat(64);
const TOKEN_B = "b".repeat(64);

test("a commitment is stable for the same voter and token", () => {
  assert.equal(commitmentFor("resident-01", TOKEN_A), commitmentFor("resident-01", TOKEN_A));
});

test("the same voter with a different token commits differently", () => {
  assert.notEqual(commitmentFor("resident-01", TOKEN_A), commitmentFor("resident-01", TOKEN_B));
});

test("different voters with the same token commit differently", () => {
  assert.notEqual(commitmentFor("resident-01", TOKEN_A), commitmentFor("resident-02", TOKEN_A));
});

test("a short token is refused, because a guessable token defeats the salt", () => {
  assert.throws(() => commitmentFor("resident-01", "short"), /at least 32 characters/);
});

test("an empty voterId is refused", () => {
  assert.throws(() => commitmentFor("   ", TOKEN_A), /non-empty string/);
});

test("issued tokens are unique and long enough to be unguessable", () => {
  const regs = issueTokens(["a", "b", "c"]);
  const tokens = new Set(regs.map((r) => r.token));
  assert.equal(tokens.size, 3);
  for (const r of regs) assert.ok(r.token.length >= 64);
});

test("issuing tokens to a duplicate voterId is refused — one person, one entry", () => {
  assert.throws(() => issueTokens(["a", "b", "a"]), /duplicate/);
});

test("a roll's hash does not depend on registration order", () => {
  const regs = issueTokens(["a", "b", "c", "d"]);
  const forward = buildRoll(regs);
  const backward = buildRoll([...regs].reverse());
  assert.equal(forward.rollHash, backward.rollHash);
});

test("changing one voter changes the roll hash", () => {
  const regs = issueTokens(["a", "b", "c"]);
  const before = buildRoll(regs);
  const after = buildRoll([...regs.slice(0, 2), { voterId: "d", token: TOKEN_A }]);
  assert.notEqual(before.rollHash, after.rollHash);
});

test("a voter can find themselves on the roll", () => {
  const regs = issueTokens(["a", "b", "c"]);
  const roll = buildRoll(regs);
  assert.equal(isOnRoll(roll, regs[1].voterId, regs[1].token), true);
});

test("a voter with the wrong token cannot claim to be on the roll", () => {
  const regs = issueTokens(["a", "b"]);
  const roll = buildRoll(regs);
  assert.equal(isOnRoll(roll, regs[0].voterId, TOKEN_B), false);
});

test("someone who was never registered is not on the roll", () => {
  const regs = issueTokens(["a", "b"]);
  const roll = buildRoll(regs);
  assert.equal(isOnRoll(roll, "gatecrasher", regs[0].token), false);
});

test("the published roll does not let an outsider enumerate who is on it", () => {
  const regs = issueTokens(["alice", "bob", "carol"]);
  const roll = buildRoll(regs);
  // An outsider knows every name on the street but holds no tokens.
  for (const name of ["alice", "bob", "carol"]) {
    assert.equal(roll.commitments.includes(name), false);
    assert.equal(roll.commitments.some((c) => c.includes(name)), false);
  }
});

test("identical rolls diff to nothing", () => {
  const regs = issueTokens(["a", "b", "c"]);
  const diff = diffRolls(buildRoll(regs), buildRoll(regs));
  assert.equal(diff.identical, true);
  assert.equal(diff.netChange, 0);
  assert.equal(diff.unchanged, 3);
});

test("a quietly added voter shows up in the diff", () => {
  const regs = issueTokens(["a", "b"]);
  const before = buildRoll(regs);
  const after = buildRoll([...regs, { voterId: "cousin", token: TOKEN_A }]);
  const diff = diffRolls(before, after);
  assert.equal(diff.added.length, 1);
  assert.equal(diff.removed.length, 0);
  assert.equal(diff.netChange, 1);
  assert.equal(diff.identical, false);
});

test("a quietly removed voter shows up in the diff", () => {
  const regs = issueTokens(["a", "b", "c"]);
  const before = buildRoll(regs);
  const after = buildRoll(regs.slice(0, 2));
  const diff = diffRolls(before, after);
  assert.equal(diff.removed.length, 1);
  assert.equal(diff.netChange, -1);
});

test("a swap that keeps the count identical is still visible", () => {
  const regs = issueTokens(["a", "b", "c"]);
  const before = buildRoll(regs);
  const after = buildRoll([...regs.slice(0, 2), { voterId: "substitute", token: TOKEN_A }]);
  const diff = diffRolls(before, after);
  assert.equal(diff.netChange, 0, "the count is unchanged, which is exactly why netChange alone is not enough");
  assert.equal(diff.added.length, 1);
  assert.equal(diff.removed.length, 1);
  assert.equal(diff.identical, false);
});

test("committing a roll without a challenge deadline is refused", () => {
  const roll = buildRoll(issueTokens(["a"]));
  assert.throws(
    () => commitRoll(new Ledger(), roll, { challengeContact: "someone" }),
    /challengeClosesAt is required/
  );
});

test("committing a roll without a named contact is refused", () => {
  const roll = buildRoll(issueTokens(["a"]));
  assert.throws(
    () => commitRoll(new Ledger(), roll, { challengeClosesAt: "2026-09-07" }),
    /challengeContact is required/
  );
});

test("a committed roll records its hash, count and challenge terms", () => {
  const ledger = new Ledger();
  const roll = buildRoll(issueTokens(["a", "b"]));
  const entry = commitRoll(ledger, roll, { challengeClosesAt: "2026-09-07", challengeContact: "the secretary" });
  assert.equal(entry.data.rollHash, roll.rollHash);
  assert.equal(entry.data.count, 2);
  assert.equal(entry.data.challengeContact, "the secretary");
  assert.equal(ledger.verifyChain().valid, true);
});

test("committing a roll against a previous one publishes what changed", () => {
  const ledger = new Ledger();
  const regs = issueTokens(["a", "b"]);
  const previousRoll = buildRoll(regs);
  const roll = buildRoll([...regs, { voterId: "c", token: TOKEN_A }]);
  const entry = commitRoll(ledger, roll, {
    challengeClosesAt: "2026-09-07",
    challengeContact: "the secretary",
    previousRoll,
  });
  assert.deepEqual(entry.data.changeFromPrevious, { added: 1, removed: 0, netChange: 1 });
});

test("the published change summary counts people without naming them", () => {
  const ledger = new Ledger();
  const regs = issueTokens(["a", "b"]);
  const entry = commitRoll(ledger, buildRoll([...regs, { voterId: "c", token: TOKEN_A }]), {
    challengeClosesAt: "2026-09-07",
    challengeContact: "the secretary",
    previousRoll: buildRoll(regs),
  });
  assert.deepEqual(Object.keys(entry.data.changeFromPrevious).sort(), ["added", "netChange", "removed"]);
});
