#!/usr/bin/env node
/**
 * demo.js — runs one whole budget round for real, then breaks it on
 * purpose to show the verification catching the break rather than just
 * claiming it would.
 *
 * Real ANU QRNG and NIST beacon network calls, no mocking — same
 * "verified live, not just argued" standard as the rest of this research
 * program. If either source is down, the fallback says so out loud in the
 * printed output; it never quietly wears a label it did not earn.
 *
 * The residents are fictional. The arithmetic is not.
 */
import { Ledger } from "./src/ledger.js";
import { issueTokens, buildRoll, commitRoll, isOnRoll, commitmentFor } from "./src/roll.js";
import { commitRound, castBallot, checkReceipt, closeBallots, drawTieBreak, tallyRound, verifyRound } from "./src/budget.js";
import { spentOnApprovals } from "./src/tally.js";
import { publish } from "./src/publish.js";
import { writeFileSync } from "node:fs";

const BUDGET = 5000;

const PROPOSALS = [
  { id: "benches", title: "Dog park benches", cost: 2000 },
  { id: "lighting", title: "Dog park lighting", cost: 1500 },
  { id: "fence", title: "Dog park fence", cost: 1500 },
  { id: "garden", title: "Community garden tools", cost: 1500 },
  { id: "snacks", title: "After-school snacks", cost: 1500 },
];

// 40 households on Maple Street. 22 of them use the dog park; 18 don't.
// Nobody here is cheating, or even strategizing — everyone votes for the
// things they actually want.
const RESIDENTS = Array.from({ length: 40 }, (_, i) => `maple-st-household-${String(i + 1).padStart(2, "0")}`);
const DOG_PARK_HOUSEHOLDS = 22;

const money = (n) => "$" + Math.round(n).toLocaleString("en-US");
const named = (id) => PROPOSALS.find((p) => p.id === id).title;
const line = () => console.log("─".repeat(72));

function step(n, label) {
  console.log("");
  line();
  console.log(`STEP ${n} — ${label}`);
  line();
}

async function main() {
  console.log("Maple Street Neighborhood Association — 2026 discretionary fund");
  console.log("(demo, fictional residents, real entropy and real arithmetic)\n");

  const ledger = new Ledger();

  /* ---------------------------------------------------------------- */
  step(0, "THE ROLL (published, with a deadline and a person to argue with)");

  const registrations = issueTokens(RESIDENTS);
  const roll = buildRoll(registrations);
  commitRoll(ledger, roll, {
    challengeClosesAt: "2026-09-07T17:00:00Z",
    challengeContact: "R. Okonkwo, association secretary, Thursdays 6-8pm at the library",
  });
  console.log(`${roll.count} households on the roll`);
  console.log(`Roll hash: ${roll.rollHash}`);
  console.log("Challenge window closes 2026-09-07, in person, before any ballot is cast.\n");

  const me = registrations[0];
  console.log(`A resident checks themselves: household ${me.voterId.slice(-2)} on the roll? ${isOnRoll(roll, me.voterId, me.token)}`);
  console.log(`Someone not registered checks: ${isOnRoll(roll, "not-a-resident", me.token)}`);
  console.log("An outsider holding the published roll and every name on the street still");
  console.log("cannot tell who is registered — the commitments are salted with tokens");
  console.log("only the residents hold.");

  /* ---------------------------------------------------------------- */
  step(1, "COMMIT (published before a single ballot exists)");

  const commitEntry = commitRound(ledger, {
    rollHash: roll.rollHash,
    proposals: PROPOSALS,
    budget: BUDGET,
    closesAt: "2026-09-21T20:00:00Z",
  });
  console.log(`${money(BUDGET)} to allocate across ${PROPOSALS.length} proposals:`);
  for (const p of PROPOSALS) console.log(`  ${p.title.padEnd(26)} ${money(p.cost)}`);
  console.log(`\nBinding rule: ${commitEntry.data.bindingRule}`);
  console.log(`Shadow rule:  ${commitEntry.data.shadowRule} (published, not binding)`);
  console.log(`Voting closes: ${commitEntry.data.closesAt}`);
  console.log(`Commitment hash: ${commitEntry.data.commitmentHash}`);

  /* ---------------------------------------------------------------- */
  step(2, "VOTE (every ballot public as it is cast)");

  const receipts = [];
  registrations.forEach((r, i) => {
    const approvals = i < DOG_PARK_HOUSEHOLDS ? ["benches", "lighting", "fence"] : ["garden", "snacks"];
    const { receipt } = castBallot(ledger, {
      voterCommitment: commitmentFor(r.voterId, r.token),
      approvals,
    });
    receipts.push(receipt);
  });
  console.log(`${receipts.length} ballots cast.`);
  console.log(`${DOG_PARK_HOUSEHOLDS} households approved the three dog park items;`);
  console.log(`${RESIDENTS.length - DOG_PARK_HOUSEHOLDS} approved the garden tools and the snacks.\n`);

  const check = checkReceipt(ledger, receipts[0]);
  console.log(`A voter checks their receipt ${receipts[0].slice(0, 16)}…`);
  console.log(`  found in the published record: ${check.found}, approving [${check.approvals.join(", ")}]`);

  /* ---------------------------------------------------------------- */
  step(3, "CLOSE (the ballot set frozen and hashed)");

  const closeEntry = closeBallots(ledger);
  console.log(`${closeEntry.data.ballotCount} ballots frozen.`);
  console.log(`Ballot set hash: ${closeEntry.data.ballotSetHash}`);

  /* ---------------------------------------------------------------- */
  step(4, "DRAW (real entropy, pulled after the close, for tie-breaks)");

  const tiebreakEntry = await drawTieBreak(ledger);
  for (const d of tiebreakEntry.data.rawDraws) {
    console.log(`  ANU draw: ${String(d.value).padStart(5)}  [${d.source}]${d.detail ? "  " + d.detail : ""}`);
  }
  const nist = tiebreakEntry.data.nistDraw;
  console.log(`  NIST beacon: ${nist.value.slice(0, 24)}…  [${nist.source}]${nist.detail ? "  " + nist.detail : ""}`);
  console.log(`\nTie-break seed: ${tiebreakEntry.data.seed}`);
  console.log("Drawn every round, whether or not there is a tie — so the presence of a");
  console.log("draw is never itself a signal about the ballots.");

  /* ---------------------------------------------------------------- */
  step(5, "TALLY (the binding rule, and the fair one beside it)");

  const resultEntry = tallyRound(ledger);
  const { binding, shadow, comparison } = resultEntry.data;

  console.log("Most votes first — BINDING:");
  for (const s of binding.steps) {
    const mark = s.outcome === "funded" ? "FUND" : "skip";
    console.log(`  ${mark}  ${named(s.proposalId).padEnd(26)} ${String(s.approvals).padStart(3)} approvals  ${money(s.cost).padStart(7)}  → ${money(s.remainingAfter)} left`);
  }
  console.log(`  spent ${money(binding.spent)} of ${money(BUDGET)}\n`);

  console.log("Equal shares — PUBLISHED FOR COMPARISON, not binding:");
  console.log(`  every voter gets $${shadow.perVoter.toFixed(2)} to spend`);
  for (const s of shadow.steps) {
    console.log(`  FUND  ${named(s.proposalId).padEnd(26)} $${s.pricePerSupporter.toFixed(2)} each from ${s.supporterCount} supporters`);
  }
  for (const r of shadow.rejected) {
    console.log(`  skip  ${named(r.proposalId).padEnd(26)} supporters had ${money(r.supporterCapacity)} left, it costs ${money(r.cost)}`);
  }
  console.log(`  would have spent ${money(shadow.spent)} of ${money(BUDGET)}`);

  /* ---------------------------------------------------------------- */
  step(6, "WHAT THE SIMPLE RULE COST");

  const dogParkBallot = { approvals: ["benches", "lighting", "fence"] };
  const otherBallot = { approvals: ["garden", "snacks"] };
  const groups = [
    ["Dog park households", DOG_PARK_HOUSEHOLDS, dogParkBallot],
    ["Everyone else", RESIDENTS.length - DOG_PARK_HOUSEHOLDS, otherBallot],
  ];
  console.log("Money spent on things each group voted for:\n");
  console.log(`  ${"".padEnd(28)}${"most votes first".padStart(18)}${"equal shares".padStart(16)}`);
  for (const [label, size, ballot] of groups) {
    const g = spentOnApprovals(binding.funded, PROPOSALS, ballot);
    const s = spentOnApprovals(shadow.funded, PROPOSALS, ballot);
    const share = Math.round((size / RESIDENTS.length) * 100);
    console.log(`  ${(label + ` (${share}%)`).padEnd(28)}${money(g).padStart(18)}${money(s).padStart(16)}`);
  }
  console.log("");
  if (comparison.agree) {
    console.log("The two rules agreed. The simple rule cost nothing in fairness this round,");
    console.log("and now that is a published fact rather than an assumption.");
  } else {
    console.log(`The rules disagreed over ${money(comparison.divergentCost)} of proposals.`);
    console.log(`  only most votes first: ${comparison.onlyBinding.map(named).join(", ") || "—"}`);
    console.log(`  only equal shares:    ${comparison.onlyShadow.map(named).join(", ") || "—"}`);
    console.log("\nNobody cheated. Every step was public and correctly computed. This is what");
    console.log("the binding rule does, and publishing the counterfactual is how the community");
    console.log("gets to decide whether it wants to keep it.");
  }

  /* ---------------------------------------------------------------- */
  step(7, "VERIFY (anyone, from the published ledger alone)");

  const check1 = verifyRound(ledger);
  console.log(`Valid: ${check1.valid}`);
  console.log(`Turnout: ${check1.ballotCount} of ${check1.rollCount} households (${Math.round(check1.turnout * 100)}%)`);
  console.log(`Ledger entries: ${ledger.entries.length}`);

  /* ---------------------------------------------------------------- */
  step(8, "PUBLISH (the file anyone can check, without installing anything)");

  const record = publish(ledger, { note: "Demo round — fictional residents, real arithmetic." });
  writeFileSync("published-round.json", record);
  console.log(`Wrote published-round.json (${(record.length / 1024).toFixed(0)} KB)`);
  console.log("");
  console.log("That one file is the whole published record: the roll commitments, the");
  console.log("proposals and costs, every ballot as cast, the entropy that seeded the");
  console.log("tie-breaks, and the recorded result.");
  console.log("");
  console.log("Open web/verify.html in any browser and drop the file on it. No server,");
  console.log("no install, no network — it re-runs every check on this page locally.");

  /* ---------------------------------------------------------------- */
  step(9, "NOW BREAK IT ON PURPOSE");

  console.log("Four tampering attempts, each one what an interested party would");
  console.log("actually try, against a ledger that has already been published.\n");

  const tamper = (label, mutate, { rechained = false } = {}) => {
    const copy = new Ledger();
    copy.entries = JSON.parse(JSON.stringify(ledger.entries));
    mutate(copy);
    if (rechained) rechain(copy);
    const r = verifyRound(copy);
    console.log(`  ${label}`);
    console.log(`    caught: ${!r.valid}${r.valid ? "" : `  \u2192  ${r.reason}${r.at !== null ? ` (entry ${r.at})` : ""}`}\n`);
  };

  tamper("Quietly flip one household's ballot to the other side", (l) => {
    l.entries.find((e) => e.type === "ballot").data.approvals = ["garden", "snacks"];
  });

  tamper("Same edit, but rebuild every hash afterwards so the chain still checks out", (l) => {
    l.entries.find((e) => e.type === "ballot").data.approvals = ["garden", "snacks"];
  }, { rechained: true });

  tamper("Add a ballot from someone never on the roll, and rebuild the chain", (l) => {
    const b = l.entries.find((e) => e.type === "ballot");
    const forged = JSON.parse(JSON.stringify(b));
    forged.data.voterCommitment = "f".repeat(64);
    l.entries.splice(b.index + 1, 0, forged);
  }, { rechained: true });

  tamper("Leave every ballot alone, just write down a nicer outcome", (l) => {
    l.entries.find((e) => e.type === "result").data.binding.funded = ["garden", "snacks", "lighting"];
  }, { rechained: true });

  line();
  console.log("Only the first is caught by the hash chain. A forger patient enough to");
  console.log("rebuild every hash gets past that immediately — which is why the chain is");
  console.log("the least interesting part of this. What catches the other three is that");
  console.log("verification re-derives the answer: the ballot set was frozen and hashed at");
  console.log("close, every voter is checked against the published roll, and the published");
  console.log("rule is re-run on the published ballots rather than trusted.\n");
  console.log("None of which says the roll was the right roll. See src/roll.js.");
  line();
}

/** Rebuild every hash from a mutated entry onward, as a careful forger would. */
function rechain(ledger) {
  let prevHash = "0".repeat(64);
  ledger.entries.forEach((entry, i) => { entry.index = i; });
  for (const entry of ledger.entries) {
    entry.prevHash = prevHash;
    const { hash, ...content } = entry;
    entry.hash = ledger.sha256(JSON.stringify(sortKeysDeep(content)));
    prevHash = entry.hash;
  }
}

function sortKeysDeep(value) {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value !== null && typeof value === "object") {
    return Object.keys(value).sort().reduce((acc, k) => { acc[k] = sortKeysDeep(value[k]); return acc; }, {});
  }
  return value;
}

main().catch((err) => {
  console.error("\nDemo failed:", err.message);
  process.exit(1);
});
