#!/usr/bin/env node
/**
 * build.js — inline the verification sources into one self-contained HTML
 * file.
 *
 * WHY A BUILD STEP IN A REPO WITH NO DEPENDENCIES. The verifier has to be
 * a single file someone can open from a USB stick, an email attachment or
 * a printout of a URL — "run a web server first" is not a verification
 * step a neighborhood association will perform. But a verifier containing
 * its own copy of the rules would be the worst possible outcome: two
 * implementations that can silently drift, in a repo whose entire argument
 * is that the published rule and the computed result must be the same
 * thing.
 *
 * So the page is generated from `src/`, never edited by hand, and
 * test/verifier.test.js fails if the committed page has drifted from the
 * sources it was built from. The generated file is committed so that
 * cloning the repo is enough to have a working verifier.
 *
 *   node web/build.js          # write web/verify.html
 *   node web/build.js --check  # exit 1 if the committed file is stale
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, "..", "src");
const OUT = join(HERE, "verify.html");

// Dependency order. Only the verification path. roll.js is absent because
// nothing a verifier does needs it — issuing tokens is an operator job that
// wants a real CSPRNG, and the roll's own hash is re-checked inside
// verifyRound from the commitments in the record.
const MODULES = [
  "sha256.js",
  "canonicalJson.js",
  "ledger.js",
  "publish.js",
  "tally.js",
  "quantumRng.js",
  "nistBeacon.js",
  "budget.js",
];

/** Strip ESM syntax so the files can be concatenated into one scope. */
function toScript(source, name) {
  const out = [];
  for (const line of source.split("\n")) {
    if (/^import\s.*;\s*$/.test(line)) continue;              // import ... from "..."
    if (/^export\s*\{[^}]*\}\s*;\s*$/.test(line)) continue;   // export { a, b };
    out.push(line.replace(/^export\s+(?=(async\s+)?(function|class|const|let)\b)/, ""));
  }
  const text = out.join("\n");
  if (/^\s*(import|export)\s/m.test(text)) {
    throw new Error(`${name}: leftover ESM syntax after stripping — the bundler needs updating, not a workaround`);
  }
  return text;
}

/**
 * Concatenating files into one scope only works if no two of them declare
 * the same top-level name. That is true today; this makes it stay true, by
 * failing the build rather than shipping a page where one module silently
 * shadows another's function.
 */
function assertNoCollisions(parts) {
  const seen = new Map();
  for (const { name, text } of parts) {
    for (const m of text.matchAll(/^(?:async\s+)?(?:function|class|const|let)\s+([A-Za-z_$][\w$]*)/gm)) {
      const id = m[1];
      if (seen.has(id)) {
        throw new Error(`top-level name "${id}" is declared in both ${seen.get(id)} and ${name}`);
      }
      seen.set(id, name);
    }
  }
}

function buildScript() {
  const parts = MODULES.map((name) => ({
    name,
    text: toScript(readFileSync(join(SRC, name), "utf8"), name),
  }));
  assertNoCollisions(parts);
  return parts.map((p) => `/* ============ src/${p.name} ============ */\n${p.text}`).join("\n\n");
}

function render() {
  const template = readFileSync(join(HERE, "template.html"), "utf8");
  const script = buildScript();
  if (!template.includes("/*INLINE_SOURCES*/")) {
    throw new Error("web/template.html has no /*INLINE_SOURCES*/ marker");
  }
  return template.replace("/*INLINE_SOURCES*/", () => script);
}

// Only act when run as a command. Without this guard, test/verifier.test.js
// importing render() would REBUILD the page as a side effect, and the
// staleness check it exists to perform would pass unconditionally — a test
// that silently fixes what it is supposed to catch.
const invokedDirectly = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

if (invokedDirectly) {
  const html = render();
  if (process.argv.includes("--check")) {
    if (!existsSync(OUT)) {
      console.error("web/verify.html has not been built — run `node web/build.js`");
      process.exit(1);
    }
    if (readFileSync(OUT, "utf8") !== html) {
      console.error("web/verify.html is stale — src/ has changed since it was built.\nRun `node web/build.js` and commit the result.");
      process.exit(1);
    }
    console.log("web/verify.html is up to date with src/");
  } else {
    writeFileSync(OUT, html);
    console.log(`wrote ${OUT} (${(html.length / 1024).toFixed(0)} KB, ${MODULES.length} modules inlined)`);
  }
}

export { render, buildScript };
