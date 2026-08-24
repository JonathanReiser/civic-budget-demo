/**
 * The verifier page is generated from src/ and committed. That is only safe
 * if the committed file cannot drift from the sources — otherwise the repo
 * ends up shipping a page that checks rounds against an older copy of the
 * rules than the one that ran them, which is the precise failure this whole
 * project argues against.
 *
 * So the staleness check is a test, not a convention.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { render, buildScript } from "../web/build.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "web", "verify.html");

test("the committed verifier page is up to date with src/", () => {
  assert.ok(existsSync(OUT), "web/verify.html is missing — run `node web/build.js`");
  assert.equal(
    readFileSync(OUT, "utf8"),
    render(),
    "web/verify.html is stale. Run `node web/build.js` and commit the result."
  );
});

test("the page carries the real verification code, not a copy of it", () => {
  const html = readFileSync(OUT, "utf8");
  for (const marker of ["src/sha256.js", "src/ledger.js", "src/tally.js", "src/budget.js", "src/publish.js"]) {
    assert.ok(html.includes(marker), `${marker} is not inlined in the built page`);
  }
  // The functions the page actually calls must be present by name.
  for (const fn of ["function verifyRound", "function openPublished", "function mostVotesFirst", "function equalShares", "function sha256"]) {
    assert.ok(html.includes(fn), `${fn} is missing from the built page`);
  }
});

test("the page reaches for nothing over the network", () => {
  const html = readFileSync(OUT, "utf8");
  // A verifier that needs the internet is not one you can run at a meeting
  // in a church basement, which is the situation it exists for.
  assert.ok(!/<script[^>]+\bsrc=/i.test(html), "the page loads an external script");
  assert.ok(!/<link[^>]+stylesheet/i.test(html), "the page loads an external stylesheet");
  assert.ok(!/@import\s/i.test(html), "the page imports an external stylesheet");
  assert.ok(!/https?:\/\/fonts\./i.test(html), "the page loads a webfont");

  // src/quantumRng.js and src/nistBeacon.js contain the ANU and NIST URLs,
  // and they are inlined because budget.js names them as default arguments.
  // They are only ever called when DRAWING entropy, never when verifying —
  // so their presence is fine, but an actual fetch on the verify path is not.
  const page = html.slice(html.indexOf("/* ============ page ============ */"));
  assert.ok(!/\bfetch\s*\(/.test(page), "the page's own code performs a fetch");
});

test("no two inlined modules declare the same top-level name", () => {
  // buildScript() throws on collision; this asserts it stays callable and
  // that the guard is actually exercised rather than dead code.
  const script = buildScript();
  assert.ok(script.length > 5000);
  const names = new Map();
  for (const m of script.matchAll(/^(?:async\s+)?(?:function|class|const|let)\s+([A-Za-z_$][\w$]*)/gm)) {
    assert.ok(!names.has(m[1]), `duplicate top-level declaration: ${m[1]}`);
    names.set(m[1], true);
  }
});

test("no ESM syntax survives into the page", () => {
  const script = buildScript();
  assert.ok(!/^\s*import\s/m.test(script), "an import statement survived the build");
  assert.ok(!/^\s*export\s/m.test(script), "an export statement survived the build");
});
