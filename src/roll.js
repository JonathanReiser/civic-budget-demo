/**
 * roll.js — committing to WHO gets to vote, before anyone votes.
 *
 * This is the part of a civic decision that cryptography does not solve,
 * and pretending otherwise is the characteristic failure of the genre.
 * Every verification in budget.js is conditional on the roll: "the tally
 * correctly counted the ballots of the people on this list" says nothing
 * about whether the list is the right list. Someone can still add fifteen
 * cousins or quietly drop a building's worth of renters, and the hash
 * chain will certify the result down to the last cent.
 *
 * What this module can actually do is narrower, and worth stating exactly:
 *
 *   1. Make the roll FIXED before ballots are cast, so it cannot be
 *      adjusted once someone sees which way the vote is going.
 *   2. Let each voter confirm, privately, that they are on it.
 *   3. Keep the roll from being enumerable by outsiders, so publishing it
 *      is not publishing a list of everyone's name and address.
 *   4. Make every change between one round and the next VISIBLE and
 *      countable, rather than something you would have to already suspect
 *      in order to look for.
 *
 * That is a real improvement over "trust us, the list is right." It is
 * not a solution. A human being still has to look at the additions and
 * removals and say whether they are legitimate, which is why commitRoll()
 * requires a challenge window and a named person to challenge to. If you
 * take one thing from this file: the checkable part is the arithmetic,
 * and the arithmetic was never where the votes go missing.
 *
 * MECHANISM. Each voter is issued a high-entropy token, privately, once.
 * What gets published is sha256(voterId : token) — so the voter (who has
 * both halves) can find themselves, while an outsider holding only the
 * published list cannot run the neighborhood's names through it and learn
 * who is registered. The token is doing the work a salt does, with the
 * added property that the voter, not the operator, is the one who can
 * demonstrate membership.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { canonicalStringify } from "./canonicalJson.js";

const TOKEN_BYTES = 32;

function sha256(str) {
  return createHash("sha256").update(str).digest("hex");
}

/**
 * The published form of one voter's registration. Deliberately NOT
 * reversible: an outsider with the full roll and a phone book still can't
 * confirm whether any particular person is on it, because they don't have
 * that person's token.
 */
export function commitmentFor(voterId, token) {
  if (typeof voterId !== "string" || voterId.trim() === "") {
    throw new Error("voterId must be a non-empty string");
  }
  if (typeof token !== "string" || token.length < 32) {
    throw new Error("token must be a string of at least 32 characters — a short token is guessable, which defeats the point");
  }
  return sha256(`${voterId}:${token}`);
}

/**
 * Issue one token per voter. In a real deployment these are handed to
 * people once, on paper, at registration — and the operator does not keep
 * them, because an operator who keeps every token can forge any voter's
 * proof of membership. This function returns them so a demo can act as
 * both sides at once; that is a demo affordance, not a design.
 */
export function issueTokens(voterIds) {
  if (!Array.isArray(voterIds) || voterIds.length === 0) {
    throw new Error("voterIds must be a non-empty array");
  }
  const seen = new Set();
  for (const id of voterIds) {
    if (typeof id !== "string" || id.trim() === "") {
      throw new Error(`every voterId must be a non-empty string, got: ${JSON.stringify(id)}`);
    }
    if (seen.has(id)) {
      throw new Error(`voterIds contains a duplicate: ${id} — one person, one entry on the roll`);
    }
    seen.add(id);
  }
  return voterIds.map((id) => ({ voterId: id, token: randomBytes(TOKEN_BYTES).toString("hex") }));
}

/**
 * Build the publishable roll from issued registrations.
 *
 * Commitments are SORTED before hashing, for two reasons. The obvious one
 * is that the roll hash must not depend on the order rows happened to come
 * out of a database. The less obvious one is that registration order is
 * itself information — it leaks roughly when each person signed up, which
 * for a list of neighbors is more than it sounds like.
 */
export function buildRoll(registrations) {
  if (!Array.isArray(registrations) || registrations.length === 0) {
    throw new Error("registrations must be a non-empty array of { voterId, token }");
  }
  const commitments = registrations.map((r) => commitmentFor(r.voterId, r.token)).sort();

  const duplicate = commitments.find((c, i) => i > 0 && c === commitments[i - 1]);
  if (duplicate) {
    throw new Error("two registrations produced the same commitment — the same voterId and token was issued twice");
  }

  return { commitments, count: commitments.length, rollHash: sha256(canonicalStringify(commitments)) };
}

/**
 * A voter's own check: "am I on the roll that was published?"
 *
 * Constant-time comparison is not really load-bearing here — the roll is
 * public, so there is no secret to leak through timing — but the habit is
 * cheap and the alternative teaches the wrong pattern to anyone who copies
 * this file for something where it does matter.
 */
export function isOnRoll(roll, voterId, token) {
  const target = Buffer.from(commitmentFor(voterId, token), "hex");
  return roll.commitments.some((c) => {
    const candidate = Buffer.from(c, "hex");
    return candidate.length === target.length && timingSafeEqual(candidate, target);
  });
}

/**
 * What changed between two rounds' rolls.
 *
 * This is the function that earns the module its place. A roll hash proves
 * a roll didn't change DURING a round; it says nothing about a roll that
 * was edited BETWEEN rounds, which is where an operator with patience
 * would actually do the work. Publishing added/removed counts every round
 * turns "nobody noticed" into "somebody would have to explain."
 *
 * It reports commitments, not names — by construction, nobody running this
 * can tell you who was added, only that eleven people were, which is the
 * question worth putting to the person who maintains the list.
 */
export function diffRolls(previousRoll, currentRoll) {
  const before = new Set(previousRoll.commitments);
  const after = new Set(currentRoll.commitments);
  const added = currentRoll.commitments.filter((c) => !before.has(c));
  const removed = previousRoll.commitments.filter((c) => !after.has(c));
  return {
    added,
    removed,
    unchanged: currentRoll.commitments.length - added.length,
    netChange: currentRoll.count - previousRoll.count,
    identical: added.length === 0 && removed.length === 0,
  };
}

/**
 * Publish the roll, and with it the two things that make it challengeable
 * rather than merely published: a deadline, and a person.
 *
 * Both are required arguments and neither has a default. A roll posted
 * with no way to contest it is a notice, not a safeguard, and this module
 * declines to help produce one.
 */
export function commitRoll(ledger, roll, { challengeClosesAt, challengeContact, previousRoll = null }) {
  if (typeof challengeClosesAt !== "string" || challengeClosesAt.trim() === "") {
    throw new Error("challengeClosesAt is required — a roll nobody has time to contest is not a roll anyone checked");
  }
  if (typeof challengeContact !== "string" || challengeContact.trim() === "") {
    throw new Error("challengeContact is required — name the person a wrongly-excluded voter goes to, or there is no remedy");
  }
  return ledger.append("roll", {
    rollHash: roll.rollHash,
    count: roll.count,
    commitments: roll.commitments,
    challengeClosesAt,
    challengeContact,
    changeFromPrevious: previousRoll ? summarizeDiff(diffRolls(previousRoll, roll)) : null,
  });
}

function summarizeDiff(diff) {
  return { added: diff.added.length, removed: diff.removed.length, netChange: diff.netChange };
}

export { sha256 };
