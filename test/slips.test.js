import { test } from "node:test";
import assert from "node:assert/strict";
import { renderSlips } from "../server/slips.js";

const TOKEN = "0123456789abcdef".repeat(4); // 64 hex chars, matches issueTokens()' real length

test("renders one slip per registration", () => {
  const html = renderSlips([
    { voterId: "a", token: TOKEN },
    { voterId: "b", token: TOKEN },
    { voterId: "c", token: TOKEN },
  ]);
  assert.equal((html.match(/class="slip"/g) || []).length, 3);
});

test("the token is grouped into readable 8-character blocks, not printed as one unbroken run", () => {
  const html = renderSlips([{ voterId: "a", token: TOKEN }]);
  const grouped = TOKEN.match(/.{1,8}/g).join(" ");
  assert.ok(html.includes(grouped));
  assert.ok(!html.includes(TOKEN + "<"), "the raw ungrouped token should not appear verbatim");
});

test("every character of the token survives grouping — nothing dropped or reordered", () => {
  const html = renderSlips([{ voterId: "a", token: TOKEN }]);
  const onPage = html.match(/<div class="token">([^<]*)<\/div>/)[1].replace(/\s/g, "");
  assert.equal(onPage, TOKEN);
});

test("a voterId containing HTML-significant characters cannot break out of its slip", () => {
  const html = renderSlips([{ voterId: '<script>alert(1)</script>', token: TOKEN }]);
  assert.ok(!html.includes("<script>alert"));
  assert.ok(html.includes("&lt;script&gt;"));
});

test("the round name is escaped the same way, and appears on every slip plus the title", () => {
  const html = renderSlips(
    [{ voterId: "a", token: TOKEN }, { voterId: "b", token: TOKEN }],
    { roundName: 'Maple St <b>"Fund"</b>' }
  );
  assert.ok(!html.includes("<b>Fund</b>"), "the raw round name must not appear unescaped anywhere");
  // Once in <title>, once per slip's .round div — 2 slips + 1 title = 3.
  assert.equal((html.match(/Maple St &lt;b&gt;/g) || []).length, 3);
});

test("an empty registration list renders a valid page with zero slips, not an error", () => {
  const html = renderSlips([]);
  assert.equal((html.match(/class="slip"/g) || []).length, 0);
  assert.ok(html.includes("<!doctype html>"));
});

test("the default round name is used when none is given", () => {
  const html = renderSlips([{ voterId: "a", token: TOKEN }]);
  assert.ok(html.includes("Civic budget round"));
});

test("output is a complete, well-formed document — doctype through closing html", () => {
  const html = renderSlips([{ voterId: "a", token: TOKEN }]);
  assert.match(html, /^<!doctype html>/);
  assert.match(html.trim(), /<\/html>\s*$/);
});
