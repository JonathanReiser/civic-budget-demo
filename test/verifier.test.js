/**
 * Every generated page in web/ is built from src/ and committed. That is
 * only safe if a committed page cannot drift from the sources it was
 * built from — otherwise the repo ships a page checking rounds, or
 * computing a counterfactual, against an older copy of the rules than
 * the one that actually ran. So the staleness check is a test, not a
 * convention, and it runs identically for every page rather than just
 * the first one that existed.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { render, buildScript, PAGES } from "../web/build.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// The function names each page must carry, because it actually calls
// them — not just "the module was inlined" but "the specific code the
// page depends on is present by name."
const REQUIRED_FUNCTIONS = {
  verify: ["function verifyRound", "function openPublished", "function mostVotesFirst", "function equalShares", "function sha256"],
  calculator: ["function mostVotesFirst", "function equalShares", "function compare", "function approvalCounts", "function sha256"],
};

for (const name of Object.keys(PAGES)) {
  const outPath = join(ROOT, "web", PAGES[name].out);

  test(`web/${PAGES[name].out} is up to date with src/`, () => {
    assert.ok(existsSync(outPath), `web/${PAGES[name].out} is missing — run \`node web/build.js\``);
    assert.equal(
      readFileSync(outPath, "utf8"),
      render(name),
      `web/${PAGES[name].out} is stale. Run \`node web/build.js\` and commit the result.`
    );
  });

  test(`web/${PAGES[name].out} carries the real rule code, not a copy of it`, () => {
    const html = readFileSync(outPath, "utf8");
    for (const module of PAGES[name].modules) {
      assert.ok(html.includes(`src/${module}`), `src/${module} is not inlined in ${PAGES[name].out}`);
    }
    for (const fn of REQUIRED_FUNCTIONS[name] ?? []) {
      assert.ok(html.includes(fn), `${fn} is missing from ${PAGES[name].out}`);
    }
  });

  test(`web/${PAGES[name].out} reaches for nothing over the network`, () => {
    const html = readFileSync(outPath, "utf8");
    // A page that needs the internet is not one you can run at a meeting
    // in a church basement, which is the situation these exist for.
    assert.ok(!/<script[^>]+\bsrc=/i.test(html), "the page loads an external script");
    assert.ok(!/<link[^>]+stylesheet/i.test(html), "the page loads an external stylesheet");
    assert.ok(!/@import\s/i.test(html), "the page imports an external stylesheet");
    assert.ok(!/https?:\/\/fonts\./i.test(html), "the page loads a webfont");

    // src/quantumRng.js and src/nistBeacon.js (verify.html only) contain
    // the ANU and NIST URLs, inlined because budget.js names them as
    // default arguments — real, but only ever called when DRAWING
    // entropy, never on the verify or calculate path. An actual fetch in
    // the page's OWN code is what would be a problem.
    const page = html.slice(html.indexOf("/* ============ page ============ */"));
    assert.ok(!/\bfetch\s*\(/.test(page), "the page's own code performs a fetch");
  });

  test(`no two modules inlined into ${PAGES[name].out} declare the same top-level name`, () => {
    // buildScript() throws on collision; this asserts it stays callable
    // and that the guard is actually exercised rather than dead code.
    const script = buildScript(name);
    assert.ok(script.length > 500);
    const names = new Map();
    for (const m of script.matchAll(/^(?:async\s+)?(?:function|class|const|let)\s+([A-Za-z_$][\w$]*)/gm)) {
      assert.ok(!names.has(m[1]), `duplicate top-level declaration: ${m[1]}`);
      names.set(m[1], true);
    }
  });

  test(`no ESM syntax survives into ${PAGES[name].out}`, () => {
    const script = buildScript(name);
    assert.ok(!/^\s*import\s/m.test(script), "an import statement survived the build");
    assert.ok(!/^\s*export\s/m.test(script), "an export statement survived the build");
  });
}

test("the calculator does not inline the ledger, roll, or entropy-drawing code", () => {
  // It computes a counterfactual on data an organizer already has — it
  // does not run or verify a round, and giving it that machinery would
  // invite someone to wire in a half-finished protocol implementation.
  const html = readFileSync(join(ROOT, "web", PAGES.calculator.out), "utf8");
  for (const absent of ["src/ledger.js", "src/publish.js", "src/budget.js", "src/roll.js"]) {
    assert.ok(!html.includes(absent), `${absent} should not be inlined into the calculator`);
  }
});
