/**
 * publish.js — turning the ledger into something that has actually been
 * published.
 *
 * Until this file existed, the repo said "anyone can verify the round from
 * the published ledger" while the ledger was a JavaScript array that
 * vanished when the process exited. Nothing was published; nothing could
 * be checked by anyone who was not running the code. That gap between the
 * claim and the fact is the reason this module is here.
 *
 * A published record is one file. It contains everything a verifier needs
 * and nothing it doesn't: the roll commitments, the round's parameters,
 * every ballot as cast, the entropy that seeded the tie-breaks, and the
 * recorded result. Hand someone that file and they can re-derive the whole
 * outcome — with web/verify.html, without installing anything.
 *
 * WHAT THIS FILE DELIBERATELY DOES NOT DO is trust the record it reads.
 * `openPublished` checks that the bytes are shaped like a ledger, and
 * stops there. Whether the hashes chain, whether the ballots came from
 * people on the roll, whether the recorded result matches what the rule
 * produces — all of that is verifyRound's job, and keeping the two
 * separate is what stops "it loaded fine" from being mistaken for "it
 * checks out."
 */
import { Ledger } from "./ledger.js";

const FORMAT = "civic-budget-record-v1";

/**
 * Serialize a ledger into the published record.
 *
 * `publishedAt` is metadata about the file, not part of the chain — it is
 * outside the entries and outside every hash, so adding it cannot change
 * whether the record verifies. A timestamp that could alter the outcome
 * would be a timestamp worth lying about.
 */
export function publish(ledger, { publishedAt = new Date().toISOString(), note = null } = {}) {
  return JSON.stringify({ format: FORMAT, publishedAt, note, entries: ledger.entries }, null, 2);
}

/**
 * Read a published record back into a ledger, WITHOUT vouching for it.
 *
 * Every check here is about shape — is this a ledger-looking file at all —
 * because a verifier needs to tell "this is not the right kind of file" from
 * "this file has been tampered with", and reporting the second when the
 * first is true sends people looking for a fraud that isn't there.
 */
export function openPublished(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`not valid JSON: ${err.message}`);
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("not a published record: expected a JSON object");
  }
  if (parsed.format !== FORMAT) {
    throw new Error(`unrecognized record format: expected ${FORMAT}, got ${JSON.stringify(parsed.format)}`);
  }
  if (!Array.isArray(parsed.entries)) {
    throw new Error("not a published record: `entries` is missing or is not a list");
  }

  parsed.entries.forEach((entry, i) => {
    for (const field of ["index", "timestamp", "type", "data", "prevHash", "hash"]) {
      if (!(field in entry)) throw new Error(`entry ${i} is missing its \`${field}\``);
    }
    if (typeof entry.hash !== "string" || !/^[0-9a-f]{64}$/.test(entry.hash)) {
      throw new Error(`entry ${i} does not have a sha256 hash`);
    }
    if (typeof entry.prevHash !== "string" || !/^[0-9a-f]{64}$/.test(entry.prevHash)) {
      throw new Error(`entry ${i} does not have a sha256 prevHash`);
    }
  });

  const ledger = new Ledger();
  ledger.entries = parsed.entries;
  return { ledger, publishedAt: parsed.publishedAt ?? null, note: parsed.note ?? null };
}

export { FORMAT };
