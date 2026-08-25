/**
 * slips.js — a printable page of voter credential slips.
 *
 * This exists for exactly one moment: setup-round.js calls it right after
 * issueTokens(), the operator prints the page immediately, cuts it into
 * individual slips, and deletes the file. It is not meant to persist —
 * see roll.js's own header on why an operator keeping tokens around is
 * the failure this whole design works to avoid. Treat this file the same
 * way you'd treat the terminal scrollback setup-round.js also prints to:
 * useful for one minute, gone after.
 *
 * A token is 64 hex characters — accurate by copy-paste, error-prone by
 * hand. Grouped into 8-character blocks here for the same reason a credit
 * card number is grouped in fours: it doesn't make the string shorter, it
 * makes a transcription error easier for a human to catch before it
 * becomes a rejected ballot.
 */
function groupToken(token) {
  return token.match(/.{1,8}/g).join(" ");
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/**
 * @param {{voterId: string, token: string}[]} registrations
 * @param {{roundName?: string}} [opts]
 * @returns {string} a complete, printable HTML page.
 */
export function renderSlips(registrations, { roundName = "Civic budget round" } = {}) {
  const slips = registrations.map((r) => `
    <div class="slip">
      <div class="who">${escapeHtml(r.voterId)}</div>
      <div class="label">Your voting token — keep this, you'll need the whole thing</div>
      <div class="token">${escapeHtml(groupToken(r.token))}</div>
      <div class="round">${escapeHtml(roundName)}</div>
    </div>`).join("\n");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Voter slips — ${escapeHtml(roundName)}</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, Helvetica, Arial, sans-serif; background: #fff; color: #14181c; }
  .sheet { display: grid; grid-template-columns: 1fr 1fr; gap: 0; }
  .slip {
    border: 1px dashed #888; padding: 16px 18px; min-height: 130px;
    display: flex; flex-direction: column; gap: 6px; justify-content: center;
    break-inside: avoid; page-break-inside: avoid;
  }
  .who { font-weight: 700; font-size: 1.05rem; }
  .label { font-size: .72rem; color: #555; text-transform: uppercase; letter-spacing: .06em; }
  .token { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: .95rem; letter-spacing: .02em; word-break: break-all; }
  .round { font-size: .72rem; color: #888; margin-top: 4px; }
  @media print {
    .slip { border-color: #000; }
  }
</style>
</head>
<body>
<div class="sheet">
${slips}
</div>
</body>
</html>
`;
}
