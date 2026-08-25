#!/usr/bin/env node
/**
 * setup-round.js — the operator side of milestone 2: commit a roll and a
 * round, write the initial ledger to disk, print each voter's token.
 *
 * This is NOT server.js. Committing a roll and a round is a one-time
 * operator act that happens before voting opens — a real deployment would
 * run this once, print the tokens to hand out on paper (see roll.js's own
 * header on why the operator should not keep them), and never run it
 * again for this round. Running it against server.js's live ledger file
 * while voting is open would be exactly the kind of after-the-fact
 * tampering this whole protocol exists to make detectable — so this
 * script refuses to overwrite a ledger file that already has ballots in
 * it, rather than silently clobbering one.
 *
 *   node server/setup-round.js
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Ledger } from "../src/ledger.js";
import { issueTokens, buildRoll, commitRoll } from "../src/roll.js";
import { commitRound } from "../src/budget.js";
import { publish, openPublished } from "../src/publish.js";
import { renderSlips } from "./slips.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const LEDGER_PATH = join(HERE, "round.json");
const SLIPS_PATH = join(HERE, "slips.html");

// Demo residents, same shape as demo.js's — real deployment replaces this
// list and the tokens are handed out on paper, not printed to a terminal.
const RESIDENTS = Array.from({ length: 12 }, (_, i) => `maple-st-household-${String(i + 1).padStart(2, "0")}`);

const PROPOSALS = [
  { id: "benches", title: "Dog park benches", cost: 2000 },
  { id: "lighting", title: "Dog park lighting", cost: 1500 },
  { id: "fence", title: "Dog park fence", cost: 1500 },
  { id: "garden", title: "Community garden tools", cost: 1500 },
  { id: "snacks", title: "After-school snacks", cost: 1500 },
];
const BUDGET = 5000;

async function main() {
  // Refuse to clobber a round that already has ballots in it — re-running
  // setup after voting has started would let an operator quietly restart
  // a round after seeing how it's going, which is the exact failure this
  // protocol exists to make detectable.
  if (existsSync(LEDGER_PATH)) {
    const text = readFileSync(LEDGER_PATH, "utf8");
    const { ledger } = openPublished(text);
    if (ledger.entries.some((e) => e.type === "ballot")) {
      throw new Error(
        `${LEDGER_PATH} already has ballots in it. Refusing to overwrite an open round — ` +
        `move or delete the file yourself if you mean to start over.`
      );
    }
    console.log(`${LEDGER_PATH} exists but has no ballots yet — recommitting fresh.`);
  }

  const ledger = new Ledger();
  const registrations = issueTokens(RESIDENTS);
  const roll = buildRoll(registrations);

  commitRoll(ledger, roll, {
    challengeClosesAt: new Date(Date.now() + 60_000).toISOString(),
    challengeContact: "R. Okonkwo, association secretary",
  });
  commitRound(ledger, {
    rollHash: roll.rollHash,
    proposals: PROPOSALS,
    budget: BUDGET,
    closesAt: new Date(Date.now() + 3600_000).toISOString(),
  });

  writeFileSync(LEDGER_PATH, publish(ledger, { note: "Maple Street — set up via server/setup-round.js" }));

  writeFileSync(SLIPS_PATH, renderSlips(registrations, { roundName: "Maple Street — discretionary fund" }));

  console.log(`\nWrote ${LEDGER_PATH}. ${roll.count} households on the roll, ${PROPOSALS.length} proposals, $${BUDGET} budget.\n`);
  console.log(`Wrote ${SLIPS_PATH} — one printable slip per voter.`);
  console.log("Print it now, cut the slips, and delete the file. A real deployment does");
  console.log("not keep a copy of anyone's token after handing it out — see src/roll.js,");
  console.log("and see server/PAPER-PATH.md for the registration-desk procedure.\n");
  console.log("Voter credentials, same reason printed here as scrollback — clear your");
  console.log("terminal history after this too:\n");
  for (const r of registrations) {
    console.log(`  ${r.voterId.padEnd(28)} ${r.token}`);
  }
  console.log(`\nStart the server with: node server/server.js`);
}

main().catch((err) => {
  console.error("setup failed:", err.message);
  process.exit(1);
});
