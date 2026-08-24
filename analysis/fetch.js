#!/usr/bin/env node
/**
 * fetch.js — build a local corpus of real participatory budgeting
 * elections from pabulib.org.
 *
 * Two passes, deliberately. Pass one reads only the first 1.5KB of each
 * file with an HTTP Range request, which is enough for the META block and
 * therefore enough to know whether the instance uses approval ballots at
 * all. Pass two downloads only the ones that qualify. Most of the corpus
 * is ordinal, cumulative or scoring — pulling multi-megabyte files to
 * discover that would be rude to somebody else's server for no reason.
 *
 *   node analysis/fetch.js            # catalogue + download approval sets
 *   node analysis/fetch.js --catalog  # catalogue only, no bulk download
 *
 * Writes analysis/catalog.json (committed, so the corpus is a fact of the
 * record rather than whatever the site served that day) and .pb files into
 * analysis/data/ (not committed — it is someone else's data, and it is big).
 */
import { mkdirSync, writeFileSync, existsSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseMeta } from "./pb.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA = join(HERE, "data");
const CATALOG = join(HERE, "catalog.json");
const BASE = "https://pabulib.org";

const CONCURRENCY = 6;      // polite; this is a small academic server
const PAUSE_MS = 120;       // between batches
const META_BYTES = 1500;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function listInstances() {
  const res = await fetch(`${BASE}/details`);
  if (!res.ok) throw new Error(`pabulib /details returned HTTP ${res.status}`);
  const html = await res.text();
  const names = new Set();
  for (const m of html.matchAll(/"([A-Za-z][A-Za-z0-9_.-]*\.pb)"/g)) names.add(m[1]);
  return [...names].sort();
}

async function fetchMeta(name) {
  const res = await fetch(`${BASE}/download/${encodeURIComponent(name)}`, {
    headers: { Range: `bytes=0-${META_BYTES}` },
  });
  if (!res.ok && res.status !== 206) return { name, error: `HTTP ${res.status}` };
  const meta = parseMeta(await res.text());
  return {
    name,
    country: meta.country ?? null,
    unit: meta.unit ?? null,
    district: meta.district ?? meta.subunit ?? null,
    instance: meta.instance ?? null,
    voteType: meta.vote_type ?? null,
    rule: meta.rule ?? null,
    numProjects: meta.num_projects ? Number(meta.num_projects) : null,
    numVotes: meta.num_votes ? Number(meta.num_votes) : null,
    budget: meta.budget ? Number(String(meta.budget).replace(/[\s,]/g, "")) : null,
    currency: meta.currency ?? null,
  };
}

async function inBatches(items, worker, label) {
  const out = [];
  for (let i = 0; i < items.length; i += CONCURRENCY) {
    const batch = items.slice(i, i + CONCURRENCY);
    out.push(...await Promise.all(batch.map(worker)));
    process.stderr.write(`\r${label}: ${Math.min(i + CONCURRENCY, items.length)}/${items.length}`);
    await sleep(PAUSE_MS);
  }
  process.stderr.write("\n");
  return out;
}

async function download(name) {
  const dest = join(DATA, name);
  if (existsSync(dest) && statSync(dest).size > 0) return { name, skipped: true };
  const res = await fetch(`${BASE}/download/${encodeURIComponent(name)}`);
  if (!res.ok) return { name, error: `HTTP ${res.status}` };
  writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
  return { name, bytes: statSync(dest).size };
}

async function main() {
  mkdirSync(DATA, { recursive: true });

  const names = await listInstances();
  console.error(`${names.length} instances listed on pabulib.org`);

  const catalog = await inBatches(names, fetchMeta, "reading metadata");
  writeFileSync(CATALOG, JSON.stringify(catalog, null, 2));

  const byType = {};
  for (const c of catalog) byType[c.voteType ?? "unreadable"] = (byType[c.voteType ?? "unreadable"] ?? 0) + 1;
  console.error("vote types:", JSON.stringify(byType));

  const approval = catalog.filter((c) => c.voteType === "approval" && c.budget > 0);
  console.error(`${approval.length} approval instances with a usable budget`);

  if (process.argv.includes("--catalog")) return;

  const results = await inBatches(approval.map((c) => c.name), download, "downloading");
  const failed = results.filter((r) => r.error);
  const fetched = results.filter((r) => r.bytes);
  const bytes = fetched.reduce((s, r) => s + r.bytes, 0);
  console.error(`downloaded ${fetched.length} files (${(bytes / 1e6).toFixed(0)} MB), ` +
                `${results.filter((r) => r.skipped).length} already present, ${failed.length} failed`);
  for (const f of failed.slice(0, 10)) console.error(`  failed: ${f.name} — ${f.error}`);
}

main().catch((err) => { console.error("\nfetch failed:", err.message); process.exit(1); });
