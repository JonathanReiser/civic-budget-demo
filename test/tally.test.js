import { test } from "node:test";
import assert from "node:assert/strict";
import {
  approvalCounts, validateTallyInput, mostVotesFirst, equalShares,
  compare, spentOnApprovals, priceFor,
} from "../src/tally.js";

const SEED = 123456789;

// The worked example: $5,000, five proposals, 40 voters split 22/18.
const PROPOSALS = [
  { id: "benches", cost: 2000 },
  { id: "lighting", cost: 1500 },
  { id: "fence", cost: 1500 },
  { id: "garden", cost: 1500 },
  { id: "snacks", cost: 1500 },
];
const BALLOTS = [
  ...Array.from({ length: 22 }, () => ({ approvals: ["benches", "lighting", "fence"] })),
  ...Array.from({ length: 18 }, () => ({ approvals: ["garden", "snacks"] })),
];

/* ---------------------------------------------------------------- input */

test("approvals are counted per proposal", () => {
  const counts = approvalCounts(PROPOSALS, BALLOTS);
  assert.equal(counts.get("benches"), 22);
  assert.equal(counts.get("garden"), 18);
});

test("a voter who ticks the same box twice is still one approval", () => {
  const counts = approvalCounts(PROPOSALS, [{ approvals: ["benches", "benches"] }]);
  assert.equal(counts.get("benches"), 1);
});

test("a ballot for a proposal that does not exist is rejected, not ignored", () => {
  assert.throws(() => validateTallyInput(PROPOSALS, [{ approvals: ["nonexistent"] }], 5000), /unknown proposal/);
});

test("a duplicate proposal id is rejected", () => {
  assert.throws(() => validateTallyInput([{ id: "a", cost: 1 }, { id: "a", cost: 2 }], [], 100), /duplicate proposal id/);
});

test("a zero or negative cost is rejected", () => {
  assert.throws(() => validateTallyInput([{ id: "a", cost: 0 }], [], 100), /positive cost/);
});

test("a zero or negative budget is rejected", () => {
  assert.throws(() => validateTallyInput(PROPOSALS, BALLOTS, 0), /positive number/);
});

/* --------------------------------------------------- rule one: greedy */

test("most votes first reproduces the worked example exactly", () => {
  const r = mostVotesFirst(PROPOSALS, BALLOTS, 5000, SEED);
  assert.deepEqual(r.funded.sort(), ["benches", "fence", "lighting"]);
  assert.equal(r.spent, 5000);
  assert.equal(r.leftover, 0);
});

test("the 55% majority takes the entire pot, honestly", () => {
  const r = mostVotesFirst(PROPOSALS, BALLOTS, 5000, SEED);
  assert.equal(spentOnApprovals(r.funded, PROPOSALS, { approvals: ["garden", "snacks"] }), 0);
  assert.equal(spentOnApprovals(r.funded, PROPOSALS, { approvals: ["benches", "lighting", "fence"] }), 5000);
});

test("a proposal that no longer fits is skipped, not treated as a full stop", () => {
  const proposals = [
    { id: "big", cost: 900 },
    { id: "small", cost: 100 },
  ];
  const ballots = [
    ...Array.from({ length: 5 }, () => ({ approvals: ["big"] })),
    ...Array.from({ length: 4 }, () => ({ approvals: ["small"] })),
  ];
  // Budget 500: "big" leads on approvals but does not fit; "small" still should.
  const r = mostVotesFirst(proposals, ballots, 500, SEED);
  assert.deepEqual(r.funded, ["small"]);
  assert.equal(r.steps.find((s) => s.proposalId === "big").outcome, "skipped");
});

test("more approvals beats cheaper", () => {
  const proposals = [{ id: "popular", cost: 400 }, { id: "cheap", cost: 100 }];
  const ballots = [
    ...Array.from({ length: 3 }, () => ({ approvals: ["popular"] })),
    { approvals: ["cheap"] },
  ];
  const r = mostVotesFirst(proposals, ballots, 400, SEED);
  assert.deepEqual(r.funded, ["popular"]);
});

test("on equal approvals the cheaper proposal is funded first", () => {
  const proposals = [{ id: "dear", cost: 400 }, { id: "cheap", cost: 100 }];
  const ballots = [{ approvals: ["dear", "cheap"] }];
  const r = mostVotesFirst(proposals, ballots, 400, SEED);
  assert.equal(r.steps[0].proposalId, "cheap");
});

test("a proposal nobody approved is never funded while approved ones remain affordable", () => {
  const proposals = [{ id: "wanted", cost: 100 }, { id: "unwanted", cost: 100 }];
  const r = mostVotesFirst(proposals, [{ approvals: ["wanted"] }], 100, SEED);
  assert.deepEqual(r.funded, ["wanted"]);
});

/* -------------------------------------- rule one: entropy tie-breaking */

test("a genuine tie is broken by the post-close seed, not by list order", () => {
  const proposals = [{ id: "alpha", cost: 100 }, { id: "beta", cost: 100 }];
  const ballots = [{ approvals: ["alpha", "beta"] }];
  const withOneSeed = mostVotesFirst(proposals, ballots, 100, 1).funded;
  const seeds = [2, 3, 4, 5, 6, 7, 8, 9, 10];
  const anyDifferent = seeds.some((s) => mostVotesFirst(proposals, ballots, 100, s).funded[0] !== withOneSeed[0]);
  assert.ok(anyDifferent, "different seeds must be able to break the same tie differently");
});

test("the same seed always breaks the same tie the same way", () => {
  const proposals = [{ id: "alpha", cost: 100 }, { id: "beta", cost: 100 }];
  const ballots = [{ approvals: ["alpha", "beta"] }];
  const first = mostVotesFirst(proposals, ballots, 100, 42);
  const second = mostVotesFirst(proposals, ballots, 100, 42);
  assert.deepEqual(first.funded, second.funded);
});

test("reordering the proposal list does not change the outcome of a tie", () => {
  const a = [{ id: "alpha", cost: 100 }, { id: "beta", cost: 100 }];
  const ballots = [{ approvals: ["alpha", "beta"] }];
  const forward = mostVotesFirst(a, ballots, 100, 42).funded;
  const backward = mostVotesFirst([...a].reverse(), ballots, 100, 42).funded;
  assert.deepEqual(forward, backward, "whoever types up the ballot paper must not get a tiebreaking vote");
});

/* --------------------------------------------- rule two: equal shares */

test("priceFor spreads a cost over supporters who can all afford it", () => {
  const q = priceFor(1500, Array.from({ length: 22 }, () => 125));
  assert.equal(q.affordable, true);
  assert.ok(Math.abs(q.price - 1500 / 22) < 1e-9);
});

test("priceFor refuses when supporters collectively cannot cover the cost", () => {
  const q = priceFor(2000, Array.from({ length: 22 }, () => 56.82));
  assert.equal(q.affordable, false);
  assert.ok(q.capacity < 2000);
});

test("priceFor lets a nearly-empty wallet contribute what it has, rest spread over the others", () => {
  // One supporter has $1, two have $100. Cost $101 is affordable: 1 + 50 + 50.
  const q = priceFor(101, [1, 100, 100]);
  assert.equal(q.affordable, true);
  assert.ok(q.price > 1, "the price per supporter must exceed the poorest wallet, which pays what it has");
  assert.ok(q.price <= 100);
});

// In the worked example lighting and fence are perfectly tied (same cost,
// same 22 supporters), as are garden and snacks. Which of each pair gets
// funded is settled by the post-close seed and is SUPPOSED to move — so
// these assert the properties that hold for every seed, and a separate
// test pins one seed's exact output as a regression check.
test("equal shares funds one item from each side, splitting the pot", () => {
  const r = equalShares(PROPOSALS, BALLOTS, 5000, SEED);
  const dogPark = r.funded.filter((id) => ["benches", "lighting", "fence"].includes(id));
  const other = r.funded.filter((id) => ["garden", "snacks"].includes(id));
  assert.equal(dogPark.length, 1);
  assert.equal(other.length, 1);
  assert.equal(r.spent, 3000);
  assert.equal(r.perVoter, 125);
});

test("both rules are fully determined by the seed — same seed, same answer", () => {
  assert.deepEqual(equalShares(PROPOSALS, BALLOTS, 5000, 123456789).funded, ["fence", "snacks"]);
  assert.deepEqual(mostVotesFirst(PROPOSALS, BALLOTS, 5000, 123456789).funded, ["fence", "lighting", "benches"]);
});

test("the seed moves which of two tied proposals wins, and nothing else", () => {
  const outcomes = [1, 42, 99, 123456789].map((seed) => equalShares(PROPOSALS, BALLOTS, 5000, seed));
  for (const r of outcomes) assert.equal(r.spent, 3000);
  const distinct = new Set(outcomes.map((r) => [...r.funded].sort().join(",")));
  assert.ok(distinct.size > 1, "different seeds must be able to resolve the same tie differently");
});

test("equal shares gives the 45% minority a share the simple rule denies them", () => {
  const r = equalShares(PROPOSALS, BALLOTS, 5000, SEED);
  assert.equal(spentOnApprovals(r.funded, PROPOSALS, { approvals: ["garden", "snacks"] }), 1500);
  assert.equal(spentOnApprovals(r.funded, PROPOSALS, { approvals: ["benches", "lighting", "fence"] }), 1500);
});

test("equal shares records why each rejected proposal was rejected", () => {
  const r = equalShares(PROPOSALS, BALLOTS, 5000, SEED);
  const benches = r.rejected.find((x) => x.proposalId === "benches");
  assert.equal(benches.reason, "its supporters could not cover it from what they had left");
  assert.ok(benches.supporterCapacity < benches.cost);
});

test("equal shares never spends more than the budget", () => {
  const r = equalShares(PROPOSALS, BALLOTS, 5000, SEED);
  assert.ok(r.spent <= 5000);
});

test("a proposal nobody approved is rejected with that stated as the reason", () => {
  const proposals = [{ id: "wanted", cost: 100 }, { id: "orphan", cost: 100 }];
  const r = equalShares(proposals, [{ approvals: ["wanted"] }], 200, SEED);
  assert.equal(r.rejected.find((x) => x.proposalId === "orphan").reason, "nobody approved it");
});

test("with no ballots at all, equal shares funds nothing rather than dividing by zero", () => {
  const r = equalShares(PROPOSALS, [], 5000, SEED);
  assert.deepEqual(r.funded, []);
  assert.equal(r.spent, 0);
});

/* ------------------------------------------ the completion step */

test("the completion step spends more than base equal shares, still within budget", () => {
  const base = equalShares(PROPOSALS, BALLOTS, 5000, SEED);
  const completed = equalShares(PROPOSALS, BALLOTS, 5000, SEED, { completion: true });
  assert.ok(completed.spent > base.spent);
  assert.ok(completed.spent <= 5000);
  assert.ok(completed.budgetMultiplier > 1);
});

test("completion is off by default", () => {
  assert.equal(equalShares(PROPOSALS, BALLOTS, 5000, SEED).budgetMultiplier, 1);
});

test("completion does not disturb a round that already spent everything it could", () => {
  const proposals = [{ id: "only", cost: 100 }];
  const ballots = [{ approvals: ["only"] }, { approvals: ["only"] }];
  const base = equalShares(proposals, ballots, 100, SEED);
  const completed = equalShares(proposals, ballots, 100, SEED, { completion: true });
  assert.deepEqual(base.funded, completed.funded);
});

/* ---------------------------------------------------- the comparison */

test("the comparison names exactly what the two rules disagreed about", () => {
  const binding = mostVotesFirst(PROPOSALS, BALLOTS, 5000, SEED);
  const shadow = equalShares(PROPOSALS, BALLOTS, 5000, SEED);
  const c = compare(binding, shadow, PROPOSALS);
  assert.equal(c.agree, false);
  assert.equal(c.onlyBinding.length, 2, "the benches, plus whichever tied dog park item the shadow rule did not fund");
  assert.equal(c.onlyShadow.length, 1, "the one non-dog-park item the shadow rule funded");
  assert.equal(c.divergentCost, 5000);
});

test("when everyone approves everything affordable, the rules agree", () => {
  const proposals = [{ id: "trees", cost: 1500 }, { id: "bench", cost: 1000 }, { id: "library", cost: 2000 }];
  const ballots = Array.from({ length: 40 }, () => ({ approvals: ["trees", "bench", "library"] }));
  const binding = mostVotesFirst(proposals, ballots, 5000, SEED);
  const shadow = equalShares(proposals, ballots, 5000, SEED);
  const c = compare(binding, shadow, proposals);
  assert.equal(c.agree, true, "divergence is not a constant — the point of measuring it");
  assert.equal(c.divergentCost, 0);
});

test("spending on approvals counts a shared proposal for both groups", () => {
  const proposals = [{ id: "shared", cost: 1000 }];
  assert.equal(spentOnApprovals(["shared"], proposals, { approvals: ["shared"] }), 1000);
  assert.equal(spentOnApprovals(["shared"], proposals, { approvals: [] }), 0);
});
