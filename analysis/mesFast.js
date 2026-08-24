/**
 * mesFast.js — the Method of Equal Shares from src/tally.js, fast enough
 * to run across hundreds of real elections with the completion step on.
 *
 * WHY THIS EXISTS. tally.js recomputes every project's price every round,
 * and each price computation sorts that project's supporters' wallets.
 * That is the right implementation there — the whole argument of this repo
 * is that a rule should be readable — but the completion step reruns the
 * entire rule about 1,100 times, and Warsaw's city-level election has
 * 78,904 ballots. The readable version would take days.
 *
 * WHAT IT IS NOT. This is not a different rule, an approximation, or a
 * heuristic. Every optimization below is exact, and `npm test` asserts
 * that this file and tally.js produce byte-identical funded lists across
 * every real instance in the corpus. If that test fails, no number
 * produced by this file means anything, which is why it runs in the main
 * suite rather than in some separate analysis-only check.
 *
 * The three optimizations, all exact:
 *
 *   1. CAPACITY PRUNING. Track each project's total remaining supporter
 *      wallet. If that total is below the project's cost, the project is
 *      unaffordable by definition, and the expensive price computation is
 *      skipped entirely. As a round proceeds most projects fall below the
 *      line and stay there, so this prunes harder as it goes.
 *
 *   2. LOWER-BOUND ORDERING. The price per supporter can never be below
 *      cost / supporters. Sorting candidates by that bound and walking in
 *      order means the search can stop as soon as the next candidate's
 *      best conceivable price is worse than the best actual price already
 *      found. The winner usually has a low ratio, so the walk stops early.
 *
 *   3. NO ALLOCATION IN THE HOT PATH. One preallocated scratch buffer for
 *      the wallet copy, reused for every project, rather than a fresh
 *      array per price computation per round.
 *
 * A note on the epsilons: the stopping rule is `bound > best + EPSILON`,
 * not `>=`. A candidate whose lower bound exactly equals the best price
 * found so far must still be evaluated, because it may win the tie on
 * approvals or on the tie-break key. Getting that boundary wrong would
 * produce a rule that agrees with tally.js almost always, which is a much
 * worse failure than one that never agrees.
 */

const EPSILON = 1e-9;

/**
 * Build the supporter/approval index once per instance. Reused unchanged
 * across all ~1,100 completion reruns, which is most of the point.
 */
export function buildIndex(projects, ballots) {
  const projectIndex = new Map(projects.map((p, i) => [p.id, i]));
  const supporters = projects.map(() => []);
  const approvedBy = ballots.map(() => []);

  ballots.forEach((b, v) => {
    for (const id of new Set(b.approvals)) {
      const pi = projectIndex.get(id);
      if (pi === undefined) continue;
      supporters[pi].push(v);
      approvedBy[v].push(pi);
    }
  });

  const widest = supporters.reduce((m, s) => Math.max(m, s.length), 0);
  return {
    ids: projects.map((p) => p.id),
    costs: Float64Array.from(projects.map((p) => p.cost)),
    supporters: supporters.map((s) => Int32Array.from(s)),
    approvedBy: approvedBy.map((a) => Int32Array.from(a)),
    approvals: Int32Array.from(supporters.map((s) => s.length)),
    nVoters: ballots.length,
    scratch: new Float64Array(widest),
  };
}

/**
 * Smallest price-per-supporter at which these supporters can cover `cost`,
 * nobody paying more than they have. Identical arithmetic to tally.js's
 * priceFor, operating on a preallocated buffer.
 */
function priceOf(cost, wallets, n) {
  const view = wallets.subarray(0, n);
  view.sort();
  let paid = 0;
  let remaining = n;
  for (let i = 0; i < n; i++) {
    const r = (cost - paid) / remaining;
    if (r <= view[i] + EPSILON) return r;
    paid += view[i];
    remaining -= 1;
  }
  return -1; // unaffordable; the caller has already checked capacity
}

/**
 * One run of equal shares at a given per-voter wallet.
 *
 * `tieKeyOf(i)` must return the same key tally.js uses — sha256 of the
 * drawn seed and the project id — so that ties resolve identically in
 * both implementations.
 */
export function equalSharesFast(index, tieKeyOf, perVoter) {
  const { costs, supporters, approvedBy, approvals, nVoters, scratch } = index;
  const nProjects = costs.length;

  const wallets = new Float64Array(nVoters).fill(perVoter);
  const capacity = new Float64Array(nProjects);
  for (let i = 0; i < nProjects; i++) capacity[i] = supporters[i].length * perVoter;

  const funded = new Uint8Array(nProjects);
  const order = [];

  // Candidates sorted once by cost/supporters — the lower bound on price.
  // Funding never lowers a price, so this order stays a valid bound.
  const bound = new Float64Array(nProjects);
  for (let i = 0; i < nProjects; i++) {
    bound[i] = supporters[i].length > 0 ? costs[i] / supporters[i].length : Infinity;
  }
  const byBound = Array.from({ length: nProjects }, (_, i) => i)
    .filter((i) => supporters[i].length > 0)
    .sort((a, b) => bound[a] - bound[b]);

  for (;;) {
    let best = -1;
    let bestPrice = Infinity;
    let bestApprovals = -1;
    let bestKey = null;

    for (const i of byBound) {
      if (funded[i]) continue;
      if (bound[i] > bestPrice + EPSILON) break;          // optimization 2
      if (capacity[i] < costs[i] - EPSILON) continue;      // optimization 1

      const s = supporters[i];
      for (let k = 0; k < s.length; k++) scratch[k] = wallets[s[k]];
      const price = priceOf(costs[i], scratch, s.length);
      if (price < 0) continue;

      if (price < bestPrice - EPSILON) {
        best = i; bestPrice = price; bestApprovals = approvals[i]; bestKey = null;
      } else if (Math.abs(price - bestPrice) < EPSILON) {
        if (approvals[i] > bestApprovals) {
          best = i; bestApprovals = approvals[i]; bestKey = null;
        } else if (approvals[i] === bestApprovals) {
          bestKey ??= tieKeyOf(best);
          const key = tieKeyOf(i);
          if (key < bestKey) { best = i; bestKey = key; }
        }
      }
    }
    if (best === -1) break;

    const s = supporters[best];
    for (let k = 0; k < s.length; k++) {
      const v = s[k];
      const paid = Math.min(wallets[v], bestPrice);
      if (paid <= 0) continue;
      wallets[v] -= paid;
      const touched = approvedBy[v];
      for (let j = 0; j < touched.length; j++) capacity[touched[j]] -= paid;
    }
    funded[best] = 1;
    order.push(best);
  }

  let spent = 0;
  for (const i of order) spent += costs[i];
  return { fundedIdx: order, funded: order.map((i) => index.ids[i]), spent };
}

/**
 * The completion step: hand every voter a bigger imaginary wallet and
 * rerun, keeping the most expensive outcome that still fits the real
 * budget. Same fixed 0.01 grid over [1, 12] as tally.js, so the two are
 * directly comparable and a verifier can reproduce either.
 */
export function equalSharesCompleted(index, tieKeyOf, budget) {
  const base = budget / index.nVoters;
  let best = equalSharesFast(index, tieKeyOf, base);
  best.multiplier = 1;

  for (let m = 1.01; m <= 12 + EPSILON; m += 0.01) {
    const attempt = equalSharesFast(index, tieKeyOf, base * m);
    if (attempt.spent <= budget + EPSILON && attempt.spent > best.spent + EPSILON) {
      best = attempt;
      best.multiplier = Number(m.toFixed(2));
    }
  }
  return best;
}
