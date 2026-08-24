/**
 * budget.js — one participatory budget round, end to end.
 *
 *   1. COMMIT  the roll hash, the proposals and their costs, the pot, the
 *              rule, and when voting closes. All in the clear, all before
 *              a single ballot exists.
 *   2. VOTE    each ballot published as it is cast, with a receipt its
 *              voter can check against the published record.
 *   3. CLOSE   the ballot set frozen and hashed. Nothing joins it after.
 *   4. DRAW    real entropy pulled from two independent public sources,
 *              AFTER the close, to seed tie-breaks.
 *   5. TALLY   the binding rule and the shadow rule, both recorded.
 *   6. VERIFY  anyone replays all of it from the published ledger alone.
 *
 * WHY BALLOTS ARE PUBLIC. Verifiable and secret at the same time is a
 * solved problem, but the solutions (Helios, ElectionGuard and relatives)
 * are systems a small community can run and cannot understand, and being
 * understood is the whole requirement here. So this protocol drops
 * secrecy, and the price is real and specific: with public ballots,
 * vote-buying and pressure from a landlord, a boss or a spouse are all
 * possible. There is no clever fix; you bound the stakes instead. This is
 * for a discretionary pot, decided among neighbors. It is emphatically not
 * for anything where somebody's housing, immigration status, job or safety
 * turns on how they voted.
 *
 * WHAT STEP 6 DOES AND DOESN'T SETTLE. Verification here proves the
 * published rule was applied exactly to the published ballots of the
 * people on the published roll. Whether that roll is the right roll is a
 * question about the community, not about the arithmetic, and roll.js says
 * more about how little of it a hash chain can answer.
 */
import { createHash } from "node:crypto";
import { canonicalStringify } from "./canonicalJson.js";
import { quantumRandomUint16 } from "./quantumRng.js";
import { nistRandomHex } from "./nistBeacon.js";
import { mostVotesFirst, equalShares, compare, BINDING_RULE, SHADOW_RULE } from "./tally.js";

const PROTOCOL = "participatory-budget-v1";
const SEED_DRAWS = 4; // independent ANU draws combined into one tie-break seed

function sha256(str) {
  return createHash("sha256").update(str).digest("hex");
}

// Must be computed identically by drawTieBreak() and verifyRound() from
// whatever raw values are on record, or an honest round fails its own
// verification for no reason. Same shape as civic-lottery-demo's
// seedMaterial(), deliberately — it is the same job.
function seedMaterial(anuDraws, nistValue) {
  return [...anuDraws.map((d) => d.value), nistValue];
}

function deriveSeed(anuDraws, nistValue) {
  return parseInt(sha256(canonicalStringify(seedMaterial(anuDraws, nistValue))).slice(0, 8), 16);
}

function ballotEntries(ledger) {
  return ledger.entries.filter((e) => e.type === "ballot");
}

function ballotsFrom(ledger) {
  return ballotEntries(ledger).map((e) => ({
    voterCommitment: e.data.voterCommitment,
    approvals: e.data.approvals,
  }));
}

function hashBallotSet(ballots) {
  return sha256(canonicalStringify(ballots));
}

function findEntry(ledger, type) {
  return ledger.entries.find((e) => e.type === type);
}

/* ------------------------------------------------------------------ */
/* Step 1 — commit                                                    */
/* ------------------------------------------------------------------ */

function validateRoundParams({ rollHash, proposals, budget, closesAt }) {
  if (typeof rollHash !== "string" || !/^[0-9a-f]{64}$/.test(rollHash)) {
    throw new Error("rollHash must be the sha256 hex of a roll published before this round — commit the roll first");
  }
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
  if (!Number.isFinite(budget) || budget <= 0) {
    throw new Error(`budget must be a positive number, got: ${budget}`);
  }
  if (typeof closesAt !== "string" || closesAt.trim() === "") {
    throw new Error("closesAt must be a non-empty string (an ISO timestamp or equivalent)");
  }
  if (proposals.every((p) => p.cost > budget)) {
    throw new Error("every proposal costs more than the entire budget — nothing could be funded, check the numbers before publishing this");
  }
}

/**
 * Publish the round's parameters before any ballot exists. Everything a
 * verifier needs to re-derive the outcome, other than the ballots
 * themselves, is fixed at this point and hashed into `commitmentHash`.
 */
export function commitRound(ledger, { rollHash, proposals, budget, closesAt, shadowCompletion = false }) {
  validateRoundParams({ rollHash, proposals, budget, closesAt });
  const payload = {
    protocol: PROTOCOL,
    rollHash,
    proposals,
    budget,
    closesAt,
    bindingRule: BINDING_RULE,
    shadowRule: SHADOW_RULE,
    shadowCompletion,
  };
  return ledger.append("commit", { ...payload, commitmentHash: sha256(canonicalStringify(payload)) });
}

/* ------------------------------------------------------------------ */
/* Step 2 — vote                                                      */
/* ------------------------------------------------------------------ */

/**
 * Cast one ballot into the public record.
 *
 * Every rejection here is a rejection a verifier could also have caught
 * after the fact by replaying the ledger — checking at cast time just
 * means the voter finds out while they can still do something about it,
 * rather than the round being quietly invalid.
 */
export function castBallot(ledger, { voterCommitment, approvals }) {
  const commitEntry = findEntry(ledger, "commit");
  const rollEntry = findEntry(ledger, "roll");
  if (!commitEntry) throw new Error("no committed round — call commitRound() first");
  if (!rollEntry) throw new Error("no committed roll — call commitRoll() before opening voting");
  if (findEntry(ledger, "close")) throw new Error("voting has closed — this ballot arrived too late to count");

  if (!rollEntry.data.commitments.includes(voterCommitment)) {
    throw new Error("this voter commitment is not on the published roll");
  }
  if (ballotEntries(ledger).some((e) => e.data.voterCommitment === voterCommitment)) {
    throw new Error("this voter has already cast a ballot in this round");
  }
  if (!Array.isArray(approvals)) throw new Error("approvals must be an array of proposal ids");

  const validIds = new Set(commitEntry.data.proposals.map((p) => p.id));
  const unique = [...new Set(approvals)];
  for (const id of unique) {
    if (!validIds.has(id)) throw new Error(`approves a proposal that is not in this round: ${id}`);
  }

  // Approvals are sorted before recording so that two voters who approved
  // the same things produce byte-identical ballots. Otherwise the order a
  // voter happened to tick the boxes in is published alongside their vote,
  // which is a small but needless piece of information about them.
  const entry = ledger.append("ballot", { voterCommitment, approvals: unique.sort() });
  return { entry, receipt: entry.hash };
}

/**
 * A voter's own check: "is the ballot I cast in the published record, as I
 * cast it?" Answerable from the receipt they were handed and nothing else.
 */
export function checkReceipt(ledger, receipt) {
  const entry = ballotEntries(ledger).find((e) => e.hash === receipt);
  if (!entry) return { found: false, reason: "no ballot in the published record has this receipt" };
  return { found: true, approvals: entry.data.approvals, index: entry.index };
}

/* ------------------------------------------------------------------ */
/* Steps 3 and 4 — close, then draw                                   */
/* ------------------------------------------------------------------ */

export function closeBallots(ledger) {
  if (!findEntry(ledger, "commit")) throw new Error("no committed round to close");
  if (findEntry(ledger, "close")) throw new Error("this round is already closed");
  const ballots = ballotsFrom(ledger);
  return ledger.append("close", { ballotCount: ballots.length, ballotSetHash: hashBallotSet(ballots) });
}

/**
 * Draw the tie-break seed from two independent real sources, after the
 * close, exactly as civic-lottery-demo draws its lottery seed.
 *
 * This runs on EVERY round, whether or not the tally actually has a tie to
 * break. Drawing only when needed would make the presence of a draw entry
 * a public signal that some tie existed, which is information about the
 * ballots that the protocol has no reason to emit; it would also give an
 * operator a reason to be interested in whether a tie occurred, which is
 * the sort of interest worth designing out.
 */
export async function drawTieBreak(ledger, anuImpl = quantumRandomUint16, nistImpl = nistRandomHex) {
  const closeEntry = findEntry(ledger, "close");
  if (!closeEntry) throw new Error("ballots must be closed before the tie-break entropy is drawn");
  if (findEntry(ledger, "tiebreak")) throw new Error("tie-break entropy has already been drawn for this round");

  const anuDraws = [];
  for (let i = 0; i < SEED_DRAWS; i++) anuDraws.push(await anuImpl());
  const nistDraw = await nistImpl();

  return ledger.append("tiebreak", {
    ballotSetHash: closeEntry.data.ballotSetHash,
    rawDraws: anuDraws,
    nistDraw,
    seed: deriveSeed(anuDraws, nistDraw.value),
  });
}

/* ------------------------------------------------------------------ */
/* Step 5 — tally                                                     */
/* ------------------------------------------------------------------ */

/**
 * Run both rules and record both. The binding result is what the money
 * follows; the shadow result is published beside it so the cost of using
 * the simple rule is a number on the record rather than something nobody
 * computed.
 */
export function tallyRound(ledger) {
  const commitEntry = findEntry(ledger, "commit");
  const tiebreakEntry = findEntry(ledger, "tiebreak");
  if (!commitEntry) throw new Error("no committed round to tally");
  if (!tiebreakEntry) throw new Error("tie-break entropy must be drawn before tallying");
  if (findEntry(ledger, "result")) throw new Error("this round has already been tallied");

  const { proposals, budget, shadowCompletion } = commitEntry.data;
  const seed = tiebreakEntry.data.seed;
  const ballots = ballotsFrom(ledger);

  const binding = mostVotesFirst(proposals, ballots, budget, seed);
  const shadow = equalShares(proposals, ballots, budget, seed, { completion: shadowCompletion });

  return ledger.append("result", {
    commitmentHash: commitEntry.data.commitmentHash,
    binding,
    shadow,
    comparison: compare(binding, shadow, proposals),
  });
}

/* ------------------------------------------------------------------ */
/* Step 6 — verify                                                    */
/* ------------------------------------------------------------------ */

/**
 * Replay the entire round from the published ledger and nothing else.
 *
 * Each check returns the FIRST thing that is wrong, and says which entry
 * it is wrong at. "Something doesn't add up" is not a finding anyone can
 * act on; "ballot at entry 27 is from a voter who is not on the roll" is
 * something a person can take to a meeting.
 */
export function verifyRound(ledger) {
  const fail = (reason, at = null) => ({ valid: false, reason, at });

  const chain = ledger.verifyChain();
  if (!chain.valid) return fail(`ledger tampered: ${chain.reason}`, chain.brokenAt);

  const rollEntry = findEntry(ledger, "roll");
  const commitEntry = findEntry(ledger, "commit");
  const closeEntry = findEntry(ledger, "close");
  const tiebreakEntry = findEntry(ledger, "tiebreak");
  const resultEntry = findEntry(ledger, "result");
  if (!rollEntry) return fail("no roll entry: there is no published record of who was entitled to vote");
  if (!commitEntry) return fail("no commit entry: the round's parameters were never published");
  if (!closeEntry) return fail("no close entry: the ballot set was never frozen");
  if (!tiebreakEntry) return fail("no tiebreak entry: the tie-break seed was never drawn");
  if (!resultEntry) return fail("no result entry: the round was never tallied");

  // The roll's own hash covers the commitments it lists.
  if (sha256(canonicalStringify(rollEntry.data.commitments)) !== rollEntry.data.rollHash) {
    return fail("the roll entry's commitments do not hash to its own recorded rollHash", rollEntry.index);
  }
  if (rollEntry.data.count !== rollEntry.data.commitments.length) {
    return fail("the roll entry's published count does not match how many commitments it actually lists", rollEntry.index);
  }

  // The round committed to that exact roll, and to its own parameters.
  if (commitEntry.data.rollHash !== rollEntry.data.rollHash) {
    return fail("the round was committed against a different roll than the one published here", commitEntry.index);
  }
  const expectedCommitment = sha256(canonicalStringify({
    protocol: commitEntry.data.protocol,
    rollHash: commitEntry.data.rollHash,
    proposals: commitEntry.data.proposals,
    budget: commitEntry.data.budget,
    closesAt: commitEntry.data.closesAt,
    bindingRule: commitEntry.data.bindingRule,
    shadowRule: commitEntry.data.shadowRule,
    shadowCompletion: commitEntry.data.shadowCompletion,
  }));
  if (expectedCommitment !== commitEntry.data.commitmentHash) {
    return fail("the commit entry's parameters do not hash to its own recorded commitmentHash", commitEntry.index);
  }

  // Every ballot came from someone on the roll, once, for real proposals,
  // and was cast before the close.
  const onRoll = new Set(rollEntry.data.commitments);
  const validIds = new Set(commitEntry.data.proposals.map((p) => p.id));
  const seenVoters = new Set();
  for (const e of ballotEntries(ledger)) {
    if (e.index > closeEntry.index) {
      return fail("a ballot was recorded after voting closed", e.index);
    }
    if (!onRoll.has(e.data.voterCommitment)) {
      return fail("a ballot was cast by someone who is not on the published roll", e.index);
    }
    if (seenVoters.has(e.data.voterCommitment)) {
      return fail("the same voter appears twice in the published ballots", e.index);
    }
    seenVoters.add(e.data.voterCommitment);
    for (const id of e.data.approvals) {
      if (!validIds.has(id)) return fail(`a ballot approves a proposal that was not in this round: ${id}`, e.index);
    }
  }

  // Nothing was added to or removed from the ballot set after the close.
  const ballots = ballotsFrom(ledger);
  if (hashBallotSet(ballots) !== closeEntry.data.ballotSetHash) {
    return fail("the published ballots do not match the ballot set that was frozen at close", closeEntry.index);
  }
  if (closeEntry.data.ballotCount !== ballots.length) {
    return fail("the close entry's ballot count does not match how many ballots are published", closeEntry.index);
  }

  // The tie-break seed really is what the recorded entropy hashes to, and
  // it was drawn against this ballot set rather than some other one.
  if (tiebreakEntry.data.ballotSetHash !== closeEntry.data.ballotSetHash) {
    return fail("the tie-break was drawn against a different ballot set than the one that was closed", tiebreakEntry.index);
  }
  if (!tiebreakEntry.data.nistDraw) {
    return fail("the tie-break entry is missing its NIST beacon contribution", tiebreakEntry.index);
  }
  const expectedSeed = deriveSeed(tiebreakEntry.data.rawDraws, tiebreakEntry.data.nistDraw.value);
  if (expectedSeed !== tiebreakEntry.data.seed) {
    return fail("the recorded tie-break seed is not what the recorded raw entropy hashes to", tiebreakEntry.index);
  }

  // Re-run both published rules and confirm they reproduce what was
  // recorded. This is the check that catches a hand-edited outcome.
  if (resultEntry.data.commitmentHash !== commitEntry.data.commitmentHash) {
    return fail("the result entry references a different commitment than the one on record", resultEntry.index);
  }
  const { proposals, budget, shadowCompletion } = commitEntry.data;
  const binding = mostVotesFirst(proposals, ballots, budget, expectedSeed);
  const shadow = equalShares(proposals, ballots, budget, expectedSeed, { completion: shadowCompletion });

  if (canonicalStringify(binding.funded) !== canonicalStringify(resultEntry.data.binding.funded)) {
    return fail("re-running the binding rule on the published ballots does not reproduce the recorded funded list", resultEntry.index);
  }
  if (canonicalStringify(shadow.funded) !== canonicalStringify(resultEntry.data.shadow.funded)) {
    return fail("re-running the shadow rule on the published ballots does not reproduce the recorded funded list", resultEntry.index);
  }

  return {
    valid: true,
    reason: null,
    at: null,
    ballotCount: ballots.length,
    rollCount: rollEntry.data.count,
    turnout: rollEntry.data.count > 0 ? ballots.length / rollEntry.data.count : 0,
    binding,
    shadow,
    comparison: compare(binding, shadow, proposals),
  };
}

export { PROTOCOL, deriveSeed, hashBallotSet, ballotsFrom };
