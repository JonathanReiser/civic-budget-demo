/**
 * tally.js — two ways to turn the same approval ballots into a funding
 * decision, and the comparison between them.
 *
 * THE BINDING RULE is `mostVotesFirst`: count approvals, sort, fund down
 * the list until the money runs out, skip anything that no longer fits.
 * It is chosen for one reason, and the reason is not that it is the best
 * rule — it is that a resident can recompute it by hand, in a meeting,
 * from the published ballots, in about ten minutes. A verification that
 * requires running this file is a verification most communities cannot
 * actually perform.
 *
 * THE SHADOW RULE is `equalShares` (the Method of Equal Shares): give
 * every voter an equal slice of the budget, and fund a proposal when its
 * own supporters can cover it out of what they have left. It is fairer in
 * a specific, defensible sense — a group that is 45% of the room cannot be
 * shut out entirely by a group that is 55% — and it is meaningfully harder
 * to explain, which is exactly why it is not the binding rule here.
 *
 * WHY RUN BOTH. Under most-votes-first, a coordinated majority can take
 * the entire pot while every step of the process remains honest, public
 * and correctly computed. That is a property of the rule, not a failure of
 * the protocol, and it is invisible unless something computes the
 * counterfactual. Running the fair rule alongside the simple one — same
 * ballots, no extra voting, one more calculation anyone can check — makes
 * the cost of the simple rule a published number instead of an assumption.
 * After a few rounds a community has its own evidence about whether the
 * two rules actually diverge, and can change its own rule for its own
 * reasons rather than having a designer choose for it up front.
 *
 * TIE-BREAKS. Both rules break ties on (1) the objective quantity, then
 * (2) cost, then (3) a hash of a seed drawn from real entropy AFTER the
 * ballots close. Step three is deliberate: the obvious alternative is
 * "whichever was listed first," which hands a quiet tiebreaking vote to
 * whoever typed up the ballot paper. Seeding from post-close entropy means
 * nobody — including whoever set the order — can know in advance which way
 * a tie will fall, while every verifier can still reproduce it exactly.
 */
import { createHash } from "node:crypto";

const BINDING_RULE = "most-votes-first-v1";
const SHADOW_RULE = "method-of-equal-shares-v1";
const EPSILON = 1e-9;

function sha256(str) {
  return createHash("sha256").update(str).digest("hex");
}

/**
 * The unpredictable-but-reproducible third tie-break key. Lexicographic
 * order on sha256(seed:proposalId) is arbitrary with respect to anything
 * anyone could have arranged in advance, and identical for every verifier
 * holding the same published seed.
 */
function tieKey(seed, proposalId) {
  return sha256(`${seed}:${proposalId}`);
}

export function approvalCounts(proposals, ballots) {
  const counts = new Map(proposals.map((p) => [p.id, 0]));
  for (const ballot of ballots) {
    for (const id of new Set(ballot.approvals)) {
      if (counts.has(id)) counts.set(id, counts.get(id) + 1);
    }
  }
  return counts;
}

/**
 * Reject malformed input loudly rather than tallying something
 * meaningless. A budget round that silently counts a vote for a proposal
 * that does not exist is worse than one that refuses to run.
 */
export function validateTallyInput(proposals, ballots, budget) {
  if (!Array.isArray(proposals) || proposals.length === 0) {
    throw new Error("proposals must be a non-empty array");
  }
  const ids = new Set();
  for (const p of proposals) {
    if (typeof p.id !== "string" || p.id.trim() === "") {
      throw new Error(`every proposal needs a non-empty string id, got: ${JSON.stringify(p.id)}`);
    }
    if (ids.has(p.id)) throw new Error(`duplicate proposal id: ${p.id}`);
    ids.add(p.id);
    if (!Number.isFinite(p.cost) || p.cost <= 0) {
      throw new Error(`proposal ${p.id} needs a positive cost, got: ${p.cost}`);
    }
  }
  if (!Array.isArray(ballots)) throw new Error("ballots must be an array");
  for (const b of ballots) {
    if (!Array.isArray(b.approvals)) {
      throw new Error("every ballot needs an approvals array");
    }
    for (const id of b.approvals) {
      if (!ids.has(id)) {
        throw new Error(`ballot approves an unknown proposal: ${id}`);
      }
    }
  }
  if (!Number.isFinite(budget) || budget <= 0) {
    throw new Error(`budget must be a positive number, got: ${budget}`);
  }
}

/* ------------------------------------------------------------------ */
/* Rule one — the binding rule                                        */
/* ------------------------------------------------------------------ */

/**
 * Sort by approvals, fund down the list, stop when the money is gone.
 *
 * Note the SKIP rather than STOP: a proposal that no longer fits is passed
 * over and the walk continues, so a cheap popular item is not stranded
 * behind an expensive one. That is a real choice with real consequences
 * and it belongs in the published rule text, not just in this file.
 */
export function mostVotesFirst(proposals, ballots, budget, tieBreakSeed) {
  validateTallyInput(proposals, ballots, budget);
  const counts = approvalCounts(proposals, ballots);

  const order = [...proposals].sort((a, b) =>
    counts.get(b.id) - counts.get(a.id) ||
    a.cost - b.cost ||
    tieKey(tieBreakSeed, a.id).localeCompare(tieKey(tieBreakSeed, b.id))
  );

  let remaining = budget;
  const funded = [];
  const steps = [];

  for (const p of order) {
    const approvals = counts.get(p.id);
    if (p.cost <= remaining) {
      remaining -= p.cost;
      funded.push(p.id);
      steps.push({ proposalId: p.id, outcome: "funded", approvals, cost: p.cost, remainingAfter: remaining });
    } else {
      steps.push({ proposalId: p.id, outcome: "skipped", approvals, cost: p.cost, remainingAfter: remaining, reason: "does not fit in what is left" });
    }
  }

  return { rule: BINDING_RULE, funded, steps, spent: budget - remaining, leftover: remaining };
}

/* ------------------------------------------------------------------ */
/* Rule two — the shadow rule                                         */
/* ------------------------------------------------------------------ */

/**
 * The smallest price-per-supporter r at which a proposal's own supporters
 * can cover its cost, with nobody paying more than they have left.
 *
 * Walking the supporters cheapest-wallet-first is what makes this correct
 * rather than just cost/supporters: a supporter who is nearly tapped out
 * contributes what remains and the rest of the cost is spread over the
 * others, so one poor wallet does not veto a proposal the group can
 * collectively afford.
 */
function priceFor(cost, wallets) {
  const sorted = [...wallets].sort((a, b) => a - b);
  const capacity = sorted.reduce((s, w) => s + w, 0);
  if (capacity < cost - EPSILON) return { affordable: false, capacity };

  let paid = 0;
  let remainingSupporters = sorted.length;
  for (const w of sorted) {
    const r = (cost - paid) / remainingSupporters;
    if (r <= w + EPSILON) return { affordable: true, price: r, capacity };
    paid += w;
    remainingSupporters -= 1;
  }
  return { affordable: true, price: cost / Math.max(1, sorted.length), capacity };
}

function runEqualShares(proposals, ballots, budget, tieBreakSeed, perVoter) {
  const counts = approvalCounts(proposals, ballots);
  const wallets = ballots.map(() => perVoter);
  const supportersOf = new Map(
    proposals.map((p) => [p.id, ballots.map((b, i) => (b.approvals.includes(p.id) ? i : -1)).filter((i) => i >= 0)])
  );

  const funded = [];
  const steps = [];
  let pool = proposals.map((p) => p.id);

  for (;;) {
    let best = null;
    for (const id of pool) {
      const supporters = supportersOf.get(id);
      if (supporters.length === 0) continue;
      const p = proposals.find((q) => q.id === id);
      const quote = priceFor(p.cost, supporters.map((i) => wallets[i]));
      if (!quote.affordable) continue;

      const candidate = { id, price: quote.price, approvals: counts.get(id), cost: p.cost, supporters };
      if (
        !best ||
        candidate.price < best.price - EPSILON ||
        (Math.abs(candidate.price - best.price) < EPSILON &&
          (candidate.approvals > best.approvals ||
            (candidate.approvals === best.approvals &&
              tieKey(tieBreakSeed, candidate.id).localeCompare(tieKey(tieBreakSeed, best.id)) < 0)))
      ) {
        best = candidate;
      }
    }
    if (!best) break;

    for (const i of best.supporters) wallets[i] = Math.max(0, wallets[i] - Math.min(wallets[i], best.price));
    funded.push(best.id);
    pool = pool.filter((id) => id !== best.id);
    steps.push({
      proposalId: best.id,
      outcome: "funded",
      cost: best.cost,
      pricePerSupporter: best.price,
      supporterCount: best.supporters.length,
    });
  }

  const rejected = pool.map((id) => {
    const p = proposals.find((q) => q.id === id);
    const supporters = supportersOf.get(id);
    const capacity = supporters.reduce((s, i) => s + wallets[i], 0);
    return {
      proposalId: id,
      outcome: "rejected",
      cost: p.cost,
      supporterCount: supporters.length,
      supporterCapacity: capacity,
      reason: supporters.length === 0 ? "nobody approved it" : "its supporters could not cover it from what they had left",
    };
  });

  const spent = funded.reduce((s, id) => s + proposals.find((p) => p.id === id).cost, 0);
  return { funded, steps, rejected, spent, leftover: budget - spent, perVoter };
}

/**
 * Equal shares, optionally with the standard completion step.
 *
 * Left alone, this rule frequently stops with money unspent: every
 * remaining proposal costs more than its own supporters can still cover,
 * even though the community as a whole has cash. The literature's fix is
 * to hand every voter a larger imaginary wallet and run the whole thing
 * again, repeatedly, keeping the most expensive outcome that still fits
 * the real budget.
 *
 * It is implemented here because leaving it out would misrepresent the
 * rule — and gated behind a flag, off by default, because it is precisely
 * the step that turns "every voter gets an equal slice" into something you
 * cannot finish explaining before people stop listening. That difficulty
 * is evidence in the argument this repo is making, not an inconvenience to
 * be smoothed over.
 */
export function equalShares(proposals, ballots, budget, tieBreakSeed, { completion = false } = {}) {
  validateTallyInput(proposals, ballots, budget);
  if (ballots.length === 0) {
    return { rule: SHADOW_RULE, funded: [], steps: [], rejected: [], spent: 0, leftover: budget, perVoter: 0, budgetMultiplier: 1 };
  }

  const base = budget / ballots.length;
  let best = { ...runEqualShares(proposals, ballots, budget, tieBreakSeed, base), budgetMultiplier: 1 };
  if (!completion) return { rule: SHADOW_RULE, ...best };

  // Fixed grid rather than a binary search: the outcome is a step function
  // of the multiplier, so a search that assumes monotone continuity can
  // land between steps. A fixed, published grid is also reproducible by a
  // verifier to the last cent, which a floating-point search is not.
  for (let m = 1.01; m <= 12 + EPSILON; m += 0.01) {
    const attempt = runEqualShares(proposals, ballots, budget, tieBreakSeed, base * m);
    if (attempt.spent <= budget + EPSILON && attempt.spent > best.spent + EPSILON) {
      best = { ...attempt, budgetMultiplier: Number(m.toFixed(2)) };
    }
  }
  return { rule: SHADOW_RULE, ...best };
}

/* ------------------------------------------------------------------ */
/* The comparison                                                     */
/* ------------------------------------------------------------------ */

/**
 * What the binding rule cost, stated as a number rather than assumed away.
 *
 * `spentOnEachGroupsApprovals` answers the question a voter in the losing
 * half actually asks: of the money that went out the door, how much went
 * to things I voted for? It is reported per ballot-pattern rather than per
 * person because that is the unit anyone can check against the published
 * ballots.
 */
export function compare(binding, shadow, proposals) {
  const inBinding = new Set(binding.funded);
  const inShadow = new Set(shadow.funded);
  const onlyBinding = binding.funded.filter((id) => !inShadow.has(id));
  const onlyShadow = shadow.funded.filter((id) => !inBinding.has(id));
  const costOf = (ids) => ids.reduce((s, id) => s + proposals.find((p) => p.id === id).cost, 0);

  return {
    agree: onlyBinding.length === 0 && onlyShadow.length === 0,
    onlyBinding,
    onlyShadow,
    bindingSpent: binding.spent,
    shadowSpent: shadow.spent,
    divergentCost: costOf(onlyBinding) + costOf(onlyShadow),
  };
}

/**
 * Per-voter: how much of the funded money went to proposals this ballot
 * approved. Overlapping approvals mean these do not sum to the total, and
 * that is correct — a proposal two groups both wanted counts for both.
 */
export function spentOnApprovals(fundedIds, proposals, ballot) {
  return fundedIds.reduce((sum, id) => {
    if (!ballot.approvals.includes(id)) return sum;
    return sum + proposals.find((p) => p.id === id).cost;
  }, 0);
}

export { BINDING_RULE, SHADOW_RULE, priceFor, tieKey };
