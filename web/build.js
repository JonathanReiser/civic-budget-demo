#!/usr/bin/env node
/**
 * build.js — inline source modules into self-contained HTML pages.
 *
 * WHY A BUILD STEP IN A REPO WITH NO DEPENDENCIES. Each page has to be a
 * single file someone can open from a USB stick, an email attachment or
 * a printout of a URL — "run a web server first" is not a step most of
 * this repo's actual audience will perform. But a page containing its
 * own copy of the rules would be the worst possible outcome: two
 * implementations that can silently drift, in a repo whose entire
 * argument is that the published rule and the computed result must be
 * the same thing.
 *
 * So every page here is generated from `src/`, never edited by hand, and
 * test/verifier.test.js fails if a committed page has drifted from the
 * sources it was built from. Generated files are committed so cloning
 * the repo is enough to have working pages, no build step required to use
 * them — only to change them.
 *
 *   node web/build.js            # write every page
 *   node web/build.js --check    # exit 1 if any committed page is stale
 *   node web/build.js verify     # write (or check, with --check) one page
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, "..", "src");

/**
 * Every generated page and exactly which modules it inlines. A page only
 * gets the modules it actually calls — the calculator has no roll, no
 * ledger, no entropy draw, because it verifies nothing and publishes
 * nothing; giving it budget.js's machinery would be dead weight that
 * only invites someone to wire it in half-finished later.
 */
const PAGES = {
  verify: {
    template: "template.html",
    out: "verify.html",
    // Dependency order. roll.js is absent because nothing a verifier
    // does needs it — issuing tokens is an operator job that wants a
    // real CSPRNG — and the roll's own hash is re-checked inside
    // verifyRound from the commitments already in the record.
    modules: ["sha256.js", "canonicalJson.js", "ledger.js", "publish.js", "tally.js", "quantumRng.js", "nistBeacon.js", "budget.js"],
  },
  calculator: {
    template: "calculator-template.html",
    out: "calculator.html",
    // Just the tally rules and what they need to hash tie-break keys.
    // No ledger, no roll, no entropy draw — this page computes a
    // counterfactual on data an organizer already has; it doesn't run or
    // verify a round.
    modules: ["sha256.js", "tally.js"],
  },
};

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

function buildScript(pageName) {
  const page = PAGES[pageName];
  if (!page) throw new Error(`unknown page "${pageName}" — expected one of: ${Object.keys(PAGES).join(", ")}`);
  const parts = page.modules.map((name) => ({
    name,
    text: toScript(readFileSync(join(SRC, name), "utf8"), name),
  }));
  assertNoCollisions(parts);
  return parts.map((p) => `/* ============ src/${p.name} ============ */\n${p.text}`).join("\n\n");
}

function render(pageName) {
  const page = PAGES[pageName];
  const template = readFileSync(join(HERE, page.template), "utf8");
  const script = buildScript(pageName);
  if (!template.includes("/*INLINE_SOURCES*/")) {
    throw new Error(`web/${page.template} has no /*INLINE_SOURCES*/ marker`);
  }
  return template.replace("/*INLINE_SOURCES*/", () => script);
}

function writeOrCheck(pageName, check) {
  const page = PAGES[pageName];
  const outPath = join(HERE, page.out);
  const html = render(pageName);
  if (check) {
    if (!existsSync(outPath)) {
      console.error(`web/${page.out} has not been built — run \`node web/build.js\``);
      return false;
    }
    if (readFileSync(outPath, "utf8") !== html) {
      console.error(`web/${page.out} is stale — src/ has changed since it was built.\nRun \`node web/build.js\` and commit the result.`);
      return false;
    }
    console.log(`web/${page.out} is up to date with src/`);
    return true;
  }
  writeFileSync(outPath, html);
  console.log(`wrote web/${page.out} (${(html.length / 1024).toFixed(0)} KB, ${page.modules.length} modules inlined)`);
  return true;
}

// Only act when run as a command. Without this guard, test/verifier.test.js
// importing render() would REBUILD pages as a side effect, and the
// staleness check it exists to perform would pass unconditionally — a
// test that silently fixes what it is supposed to catch.
const invokedDirectly = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

if (invokedDirectly) {
  const check = process.argv.includes("--check");
  const named = process.argv.slice(2).find((a) => !a.startsWith("--"));
  const targets = named ? [named] : Object.keys(PAGES);
  const results = targets.map((name) => writeOrCheck(name, check));
  if (results.some((ok) => !ok)) process.exit(1);
}

export { render, buildScript, PAGES };
