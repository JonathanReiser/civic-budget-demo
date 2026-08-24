#!/usr/bin/env node
/**
 * run.js — the study.
 *
 * THE QUESTION. This repo's argument is that a community should run the
 * rule people can check (most votes first) and publish what the fair rule
 * (equal shares) would have done beside it. That is only worth the trouble
 * if the two rules actually disagree. So: across real, published
 * participatory budgeting elections, how much of the budget do they
 * disagree about?
 *
 * FAIRNESS OF THE COMPARISON. Equal shares run without its completion step
 * underspends badly — it stops when no group can still afford anything on
 * its own — and comparing an underspending rule to one that empties the
 * pot would manufacture disagreement. So the completion step is ON here,
 * at the same 0.01 grid src/tally.js uses.
 *
 * THE HEADLINE METRIC is `overlapPct`: the share of the budget spent on
 * projects BOTH rules funded. It is reported rather than a "divergence"
 * figure because divergence summed over two exclusive sets can exceed
 * 100% and reads as nonsense. Overlap is bounded, interpretable, and
 * answers the question a resident would ask: how much of this would have
 * happened either way?
 *
 * Resumable: results append to results.jsonl and completed instances are
 * skipped, because this takes hours and losing it to one bad file would
 * be its own kind of finding.
 *
 *   node analysis/run.js              # full corpus
 *   node analysis/run.js --limit 20   # a quick pass
 *   node analysis/run.js --report     # rebuild csv/summary from results.jsonl
 */
import { readdirSync, existsSync, readFileSync, appendFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadPb, clean, usability } from "./pb.js";
import { mostVotesFirst, tieKey } from "../src/tally.js";
import { buildIndex, equalSharesCompleted } from "./mesFast.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA = join(HERE, "data");
const JSONL = join(HERE, "results.jsonl");
const CSV = join(HERE, "results.csv");
const SUMMARY = join(HERE, "RESULTS.md");

// One fixed seed for the whole study. In a real round this comes from
// post-close entropy; here it only has to be published and constant, so
// that every instance is tie-broken the same way and anyone re-running
// this gets the same table.
const SEED = 20260824;

const pct = (x, of) => (of > 0 ? (100 * x) / of : 0);
const costOf = (ids, byId) => ids.reduce((s, id) => s + (byId.get(id) ?? 0), 0);

function analyze(file) {
  const raw = loadPb(join(DATA, file));
  const inst = clean(raw);
  const check = usability(inst);
  if (!check.usable) return { file, skipped: true, reasons: check.reasons };

  const byId = new Map(inst.projects.map((p) => [p.id, p.cost]));
  const t0 = Date.now();

  const greedy = mostVotesFirst(inst.projects, inst.ballots, inst.budget, SEED);
  const index = buildIndex(inst.projects, inst.ballots);
  const mes = equalSharesCompleted(index, (i) => tieKey(SEED, index.ids[i]), inst.budget);

  const G = new Set(greedy.funded);
  const M = new Set(mes.funded);
  const both = greedy.funded.filter((id) => M.has(id));
  const greedyOnly = greedy.funded.filter((id) => !M.has(id));
  const mesOnly = mes.funded.filter((id) => !G.has(id));

  // Where a city published its own outcome, check this repo's greedy
  // against what actually got funded. selected=2 means funded outside the
  // regular budget, which is not a comparable decision.
  const official = inst.projects.filter((p) => p.selected === 1).map((p) => p.id);
  const officialCheck = official.length
    ? {
        officialFunded: official.length,
        matchedByGreedy: official.filter((id) => G.has(id)).length,
        greedyExtra: greedy.funded.filter((id) => !official.includes(id)).length,
      }
    : null;

  return {
    file,
    skipped: false,
    country: raw.meta.country ?? null,
    unit: raw.meta.unit ?? null,
    district: raw.meta.district ?? raw.meta.subunit ?? null,
    year: raw.meta.instance ?? null,
    officialRule: raw.officialRule ?? null,
    projects: inst.projects.length,
    ballots: inst.ballots.length,
    budget: inst.budget,
    greedyFunded: greedy.funded.length,
    greedySpent: greedy.spent,
    mesFunded: mes.funded.length,
    mesSpent: mes.spent,
    mesMultiplier: mes.multiplier,
    bothCost: costOf(both, byId),
    greedyOnlyCost: costOf(greedyOnly, byId),
    mesOnlyCost: costOf(mesOnly, byId),
    overlapPct: pct(costOf(both, byId), inst.budget),
    identical: greedyOnly.length === 0 && mesOnly.length === 0,
    officialCheck,
    ms: Date.now() - t0,
  };
}

function loadDone() {
  if (!existsSync(JSONL)) return new Map();
  const rows = new Map();
  for (const line of readFileSync(JSONL, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line); rows.set(r.file, r); } catch { /* partial last line */ }
  }
  return rows;
}

function median(xs) {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function report(rows) {
  const used = rows.filter((r) => !r.skipped);
  const skipped = rows.filter((r) => r.skipped);

  const header = [
    "file", "country", "unit", "district", "year", "projects", "ballots", "budget",
    "greedy_funded", "greedy_spent", "mes_funded", "mes_spent", "mes_multiplier",
    "both_cost", "greedy_only_cost", "mes_only_cost", "overlap_pct", "identical",
  ];
  const csv = [header.join(",")];
  for (const r of used) {
    csv.push([
      r.file, r.country, r.unit, r.district ?? "", r.year, r.projects, r.ballots, r.budget,
      r.greedyFunded, r.greedySpent, r.mesFunded, r.mesSpent, r.mesMultiplier,
      Math.round(r.bothCost), Math.round(r.greedyOnlyCost), Math.round(r.mesOnlyCost),
      r.overlapPct.toFixed(2), r.identical,
    ].map((v) => (typeof v === "string" && v.includes(",") ? `"${v}"` : v)).join(","));
  }
  writeFileSync(CSV, csv.join("\n") + "\n");

  const overlaps = used.map((r) => r.overlapPct);
  const ratio = used.map((r) => r.mesFunded / Math.max(1, r.greedyFunded));
  const agreeCount = used.filter((r) => r.identical).length;
  const q = (f) => { const s = [...overlaps].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * f))]; };

  const byCountry = {};
  for (const r of used) (byCountry[r.country] ??= []).push(r.overlapPct);

  const official = used.filter((r) => r.officialCheck);
  const officialMissed = official.filter((r) => r.officialCheck.matchedByGreedy < r.officialCheck.officialFunded);

  // The rule census comes from the full catalogue, not just the analyzed
  // rows: what cities declare they used is a fact about the field, and it
  // holds whether or not a given instance made it into this study.
  let catalogApproval = [];
  try {
    catalogApproval = JSON.parse(readFileSync(join(HERE, "catalog.json"), "utf8"))
      .filter((c) => c.voteType === "approval" && c.budget > 0);
  } catch { /* catalogue absent; the section degrades to empty */ }
  const ruleCensus = catalogApproval.reduce((acc, c) => {
    const key = c.rule || "(none)";
    acc[key] = (acc[key] ?? 0) + 1;
    return acc;
  }, {});

  const lines = [
    "# How often do the two rules actually agree?",
    "",
    "Generated by `node analysis/run.js`. Every number here is reproducible from",
    "the published corpus (`analysis/catalog.json`) and the fixed seed in `run.js`.",
    "",
    "## Corpus",
    "",
    `- **${used.length} real participatory budgeting elections** with approval ballots`,
    `- ${Object.keys(byCountry).sort().join(", ")}`,
    `- ${used.reduce((s, r) => s + r.ballots, 0).toLocaleString("en-US")} ballots, ` +
      `${used.reduce((s, r) => s + r.projects, 0).toLocaleString("en-US")} funding proposals`,
    `- ${skipped.length} instances excluded (see "What was excluded")`,
    "",
    "The corpus is approval-ballot elections only, by construction. Pabulib also",
    "publishes `choose-1`, `cumulative` and `ordinal` elections; both rules here",
    "are defined over approval ballots, so those were never downloaded rather",
    "than being silently dropped later. `catalog.json` has the full census.",
    "",
    "## The result",
    "",
    "Share of the budget spent on projects **both** rules funded:",
    "",
    "| | overlap |",
    "|---|---|",
    `| 10th percentile | ${q(0.1).toFixed(1)}% |`,
    `| 25th percentile | ${q(0.25).toFixed(1)}% |`,
    `| **median** | **${median(overlaps).toFixed(1)}%** |`,
    `| 75th percentile | ${q(0.75).toFixed(1)}% |`,
    `| 90th percentile | ${q(0.9).toFixed(1)}% |`,
    "",
    `Elections where the two rules funded **exactly** the same set: ` +
      `**${agreeCount} of ${used.length}** (${pct(agreeCount, used.length).toFixed(1)}%).`,
    "",
    `Equal shares funds a median of **${median(ratio).toFixed(1)}×** as many projects as most votes first ` +
      `— it spreads the same money across more, smaller proposals.`,
    "",
    "## By country",
    "",
    "One country supplies most of the corpus, so a bare median is partly a",
    "statement about Polish municipal PB. Split out:",
    "",
    "| country | elections | median overlap |",
    "|---|---|---|",
    ...Object.entries(byCountry).sort().map(([c, xs]) =>
      `| ${c} | ${xs.length} | ${median(xs).toFixed(1)}% |`),
    "",
    "## By size of election",
    "",
    "Most of the corpus is small local elections, so it is worth checking",
    "whether the headline median is an artifact of that. Read the table before",
    "assuming a direction — the relationship is not obviously monotone.",
    "",
    "| ballots | elections | median overlap | median proposals |",
    "|---|---|---|---|",
    ...(() => {
      const bands = [
        ["under 1,000", (r) => r.ballots < 1000],
        ["1,000–4,999", (r) => r.ballots >= 1000 && r.ballots < 5000],
        ["5,000–19,999", (r) => r.ballots >= 5000 && r.ballots < 20000],
        ["20,000 and up", (r) => r.ballots >= 20000],
      ];
      return bands.map(([label, pred]) => {
        const xs = used.filter(pred);
        if (!xs.length) return `| ${label} | 0 | — | — |`;
        return `| ${label} | ${xs.length} | ${median(xs.map((r) => r.overlapPct)).toFixed(1)}% | ` +
               `${median(xs.map((r) => r.projects)).toFixed(0)} |`;
      });
    })(),
    "",
    "## What rule do real cities actually use?",
    "",
    "Every election in the catalogue declares the rule its city applied. Across",
    `all ${catalogApproval.length} approval instances published on Pabulib:`,
    "",
    "| declared rule | elections |",
    "|---|---|",
    ...Object.entries(ruleCensus).sort((a, b) => b[1] - a[1]).map(([r, n]) => `| \`${r}\` | ${n} |`),
    "",
    "Nearly all of them are variants of the same idea this repo makes binding —",
    "count approvals, fund down the list. The named variants differ mostly in what",
    "happens when a project no longer fits: `greedy-no-skip` stops there, plain",
    "`greedy` passes over it and keeps walking. `src/tally.js` calls that \"a real",
    "choice with real consequences\"; it is a live disagreement between real",
    "municipalities, not a hypothetical.",
    "",
    `The Method of Equal Shares appears as the declared rule in ` +
      `**${ruleCensus["equalshares/add1"] ?? 0}** of them. So the rule this repo publishes as a ` +
      "non-binding counterfactual is not merely theoretical — but it is also not what",
    "communities are choosing, which is the situation the counterfactual is for.",
    "",
    "## Checking the implementation against reality",
    "",
    official.length
      ? `${official.length} of these elections publish the outcome the city actually funded, which ` +
        `makes the corpus a test of this repo's \`mostVotesFirst\` rather than just input for it. ` +
        `It reproduced every officially funded project in ` +
        `**${official.length - officialMissed.length} of ${official.length}**.\n\n` +
        `The ${officialMissed.length} it did not are accounted for by those elections' own declared rule:\n\n` +
        "| declared rule | missed | reproduced |\n|---|---|---|\n" +
        Object.entries(
          official.reduce((acc, r) => {
            const key = r.officialRule || "(none)";
            acc[key] ??= { missed: 0, ok: 0 };
            if (r.officialCheck.matchedByGreedy < r.officialCheck.officialFunded) acc[key].missed++;
            else acc[key].ok++;
            return acc;
          }, {})
        ).sort((a, b) => b[1].missed - a[1].missed)
          .map(([r, v]) => `| \`${r}\` | ${v.missed} | ${v.ok} |`).join("\n") +
        "\n\nNone of the differences trace to the tally arithmetic. They trace to rules and " +
        "constraints this repo deliberately does not model:\n\n" +
        "- `greedy-custom` and `greedy-no-skip` cities **stop** where standard greedy skips.\n" +
        "- `equalshares/add1` cities ran **the other rule entirely**.\n" +
        "- `greedy-exclusive` cities add constraints on top of the count — Lublin allows at " +
        "most one citywide infrastructure project per district, so highly-ranked projects " +
        "lose to geography rather than to votes.\n" +
        "- `greedy-threshold` instances include **post-hoc budget changes** — Łódź reallocated " +
        "unspent district money to the citywide pot after voting, raising the budget the " +
        "result was actually computed against.\n" +
        "- Several `unknown` instances state in their own metadata that a large share of " +
        "votes were cast **on paper** and are not in the file, so the published winners were " +
        "never determined by these ballots alone.\n\n" +
        "Worth stating plainly: this does not validate `mostVotesFirst` as a model of how " +
        "cities decide. It validates the arithmetic, and it measures how much real municipal " +
        "practice layers on top of it — carve-outs, quotas, mid-process budget moves, and " +
        "ballots that never make it into the published file. A community adopting this repo " +
        "would be adopting the simple part of what cities actually do."
      : "No instance in this corpus published its official outcome.",
    "",
    "## What was excluded, and why",
    "",
    "| reason | instances |",
    "|---|---|",
    ...Object.entries(
      skipped.reduce((acc, r) => {
        for (const reason of r.reasons) {
          const key = reason.replace(/\d[\d,.]*/g, "N").replace(/is \w+, not approval/, "is not approval");
          acc[key] = (acc[key] ?? 0) + 1;
        }
        return acc;
      }, {})
    ).sort((a, b) => b[1] - a[1]).map(([k, v]) => `| ${k} | ${v} |`),
    "",
    "## Caveats",
    "",
    "- **Ties are broken with one fixed seed.** In a real round that seed comes",
    "  from post-close entropy. Here it is a published constant so the table is",
    "  reproducible; a different seed moves individual tied projects but not the",
    "  distribution.",
    "- **Equal shares is run with its completion step**, so both rules spend",
    "  comparably. Without it, MES underspends and the disagreement looks larger",
    "  than it is.",
    "- **Overlap is measured by cost, not by project count.** A rule that funds",
    "  many cheap projects and one that funds a few expensive ones can overlap",
    "  substantially by count while spending the money very differently.",
    "- **This says nothing about which rule is better.** It measures how much the",
    "  choice matters, which is the question that decides whether publishing the",
    "  counterfactual is worth anyone's time.",
    "",
  ];
  writeFileSync(SUMMARY, lines.join("\n"));

  console.log(`\n${used.length} elections analyzed, ${skipped.length} excluded`);
  console.log(`median overlap: ${median(overlaps).toFixed(1)}% of budget`);
  console.log(`exact agreement: ${agreeCount}/${used.length}`);
  console.log(`wrote ${CSV} and ${SUMMARY}`);
}

async function main() {
  mkdirSync(DATA, { recursive: true });
  const done = loadDone();

  if (process.argv.includes("--report")) { report([...done.values()]); return; }

  const limitArg = process.argv.indexOf("--limit");
  let files = readdirSync(DATA).filter((f) => f.endsWith(".pb")).sort();
  if (limitArg > -1) files = files.slice(0, Number(process.argv[limitArg + 1]));

  const todo = files.filter((f) => !done.has(f));
  console.log(`${files.length} files, ${done.size} already done, ${todo.length} to run`);

  let n = 0;
  for (const file of todo) {
    let row;
    try {
      row = analyze(file);
    } catch (err) {
      row = { file, skipped: true, reasons: [`error: ${err.message}`] };
    }
    appendFileSync(JSONL, JSON.stringify(row) + "\n");
    done.set(file, row);
    n++;
    const tag = row.skipped ? `skipped (${row.reasons[0]})` : `overlap ${row.overlapPct.toFixed(1)}%  ${row.ms}ms`;
    console.log(`[${String(n).padStart(4)}/${todo.length}] ${file.replace(".pb", "").padEnd(52)} ${tag}`);
  }

  report([...done.values()]);
}

main().catch((err) => { console.error("run failed:", err.message); process.exit(1); });
