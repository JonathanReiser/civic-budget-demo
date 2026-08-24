/**
 * The analysis in analysis/ uses a fast Method of Equal Shares. Every
 * number it reports is worthless unless that implementation is the SAME
 * RULE as the readable one in src/tally.js, so the equivalence is asserted
 * here, in the main suite, rather than in some analysis-only check that
 * nobody runs.
 *
 * Two layers:
 *
 *   1. Synthetic cases that always run — ties, exhausted wallets,
 *      unaffordable projects, single voters, and a few hundred randomized
 *      instances. These cover the boundaries where an optimization is
 *      most likely to diverge from the thing it optimizes.
 *   2. Real Pabulib elections, when the corpus has been fetched. Skipped
 *      with a message when it hasn't, because `npm test` must pass on a
 *      fresh clone with no network.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { equalShares, tieKey } from "../src/tally.js";
import { buildIndex, equalSharesFast } from "../analysis/mesFast.js";
import { loadPb, clean, usability } from "../analysis/pb.js";

const DATA = join(dirname(fileURLToPath(import.meta.url)), "..", "analysis", "data");
const SEED = 20260824;

function bothRules(projects, ballots, budget, seed = SEED) {
  const reference = equalShares(projects, ballots, budget, seed);
  const index = buildIndex(projects, ballots);
  const fast = equalSharesFast(index, (i) => tieKey(seed, index.ids[i]), budget / ballots.length);
  return { reference, fast };
}

function assertSame(projects, ballots, budget, label, seed = SEED) {
  const { reference, fast } = bothRules(projects, ballots, budget, seed);
  assert.deepEqual(fast.funded, reference.funded, `funded lists differ: ${label}`);
  assert.ok(Math.abs(fast.spent - reference.spent) < 1e-6, `spend differs: ${label}`);
}

/* ------------------------------------------------------- boundaries */

test("fast and readable agree on the worked example", () => {
  const projects = [
    { id: "benches", cost: 2000 }, { id: "lighting", cost: 1500 }, { id: "fence", cost: 1500 },
    { id: "garden", cost: 1500 }, { id: "snacks", cost: 1500 },
  ];
  const ballots = [
    ...Array.from({ length: 22 }, () => ({ approvals: ["benches", "lighting", "fence"] })),
    ...Array.from({ length: 18 }, () => ({ approvals: ["garden", "snacks"] })),
  ];
  assertSame(projects, ballots, 5000, "worked example");
});

test("fast and readable break a perfect tie the same way", () => {
  const projects = [{ id: "alpha", cost: 100 }, { id: "beta", cost: 100 }];
  const ballots = Array.from({ length: 10 }, () => ({ approvals: ["alpha", "beta"] }));
  // Several seeds, because a tie-break that happens to agree once proves
  // nothing — the lower-bound cutoff is exactly where a wrong boundary
  // would show up as an occasional disagreement.
  for (const seed of [1, 2, 3, 7, 42, 999, 20260824]) {
    assertSame(projects, ballots, 100, `tie with seed ${seed}`, seed);
  }
});

test("fast and readable agree when everything is unaffordable", () => {
  const projects = [{ id: "moon", cost: 1e9 }, { id: "mars", cost: 2e9 }];
  const ballots = Array.from({ length: 5 }, () => ({ approvals: ["moon", "mars"] }));
  assertSame(projects, ballots, 1000, "nothing affordable");
});

test("fast and readable agree when one voter is nearly tapped out", () => {
  const projects = [{ id: "a", cost: 90 }, { id: "b", cost: 90 }, { id: "c", cost: 30 }];
  const ballots = [
    { approvals: ["a", "b", "c"] }, { approvals: ["a", "b"] }, { approvals: ["a"] },
    { approvals: ["b", "c"] }, { approvals: ["c"] },
  ];
  assertSame(projects, ballots, 150, "uneven wallets");
});

test("fast and readable agree with a single voter", () => {
  const projects = [{ id: "a", cost: 40 }, { id: "b", cost: 70 }];
  assertSame(projects, [{ approvals: ["a", "b"] }], 100, "one voter");
});

test("fast and readable agree when some projects have no supporters", () => {
  const projects = [{ id: "wanted", cost: 50 }, { id: "orphan", cost: 50 }];
  const ballots = [{ approvals: ["wanted"] }, { approvals: ["wanted"] }];
  assertSame(projects, ballots, 100, "orphan project");
});

/* ---------------------------------------------------- randomized */

test("fast and readable agree across 300 randomized instances", () => {
  // Deterministic pseudo-random so a failure is reproducible from the seed
  // printed in the assertion message, not a heisenbug.
  let state = 987654321;
  const rand = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };

  for (let trial = 0; trial < 300; trial++) {
    const nProjects = 2 + Math.floor(rand() * 8);
    const nVoters = 1 + Math.floor(rand() * 25);
    // Costs drawn from a small set so exact ties are COMMON rather than
    // vanishingly rare — ties are the interesting case.
    const projects = Array.from({ length: nProjects }, (_, i) => ({
      id: `p${i}`,
      cost: [50, 100, 150, 200][Math.floor(rand() * 4)],
    }));
    const ballots = [];
    for (let v = 0; v < nVoters; v++) {
      const approvals = projects.filter(() => rand() < 0.5).map((p) => p.id);
      if (approvals.length) ballots.push({ approvals });
    }
    if (!ballots.length) continue;
    const budget = 100 + Math.floor(rand() * 900);
    assertSame(projects, ballots, budget, `randomized trial ${trial} (state seed 987654321)`);
  }
});

/* --------------------------------------------------- real elections */

test("fast and readable agree on real Pabulib elections", (t) => {
  if (!existsSync(DATA)) {
    t.skip("no corpus — run `node analysis/fetch.js` to fetch real elections");
    return;
  }
  const files = readdirSync(DATA).filter((f) => f.endsWith(".pb"));
  if (files.length === 0) {
    t.skip("corpus directory is empty — run `node analysis/fetch.js`");
    return;
  }

  // The readable implementation is quadratic-ish, so cap this at instances
  // it can finish in reasonable time. The point is that the two agree on
  // real ballot structure, which small real elections demonstrate as well
  // as large ones — and analysis/run.js re-asserts on everything it uses.
  let checked = 0;
  for (const f of files.sort()) {
    const inst = clean(loadPb(join(DATA, f)));
    if (!usability(inst).usable) continue;
    if (inst.ballots.length > 4000) continue;
    assertSame(inst.projects, inst.ballots, inst.budget, f);
    if (++checked >= 40) break;
  }
  assert.ok(checked > 0, "corpus present but no usable instance was small enough to cross-check");
});
