/**
 * pb.js — read a Pabulib .pb file into the shape src/tally.js already takes.
 *
 * Pabulib (pabulib.org) publishes real participatory budgeting elections
 * in a three-section format: META / PROJECTS / VOTES, semicolon-delimited,
 * with a field containing a semicolon wrapped in double quotes. Approval
 * ballots are a comma-separated list of project ids in the `vote` column,
 * which is exactly what tally.js wants — no adapter needed beyond parsing.
 */
import { readFileSync } from "node:fs";

/** Split one row, honouring double-quoted fields that contain semicolons. */
function splitRow(line) {
  const out = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') { cur += '"'; i++; }
      else inQuotes = !inQuotes;
    } else if (ch === ";" && !inQuotes) {
      out.push(cur); cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

const num = (v) => Number(String(v ?? "").replace(/[\s, ]/g, ""));

/** Parse just the META block. Cheap enough to run over a partial download. */
export function parseMeta(text) {
  const meta = {};
  for (const raw of text.split(/\r?\n/)) {
    const t = raw.trim();
    if (t === "" || t === "META") continue;
    if (t === "PROJECTS" || t === "VOTES") break;
    const cells = splitRow(raw);
    if (cells[0] === "key") continue;
    meta[cells[0]] = cells[1];
  }
  return meta;
}

export function loadPb(path) {
  const lines = readFileSync(path, "utf8").split(/\r?\n/);
  const meta = {};
  const projects = [];
  const ballots = [];

  let section = null;
  let header = null;

  for (const raw of lines) {
    if (raw.trim() === "") continue;
    const first = raw.split(";")[0].trim();
    if (first === "META" || first === "PROJECTS" || first === "VOTES") {
      section = first; header = null; continue;
    }
    const cells = splitRow(raw);

    if (section === "META") {
      if (cells[0] === "key") continue;
      meta[cells[0]] = cells[1];
    } else if (section === "PROJECTS") {
      if (!header) { header = cells.map((c) => c.trim()); continue; }
      const row = Object.fromEntries(header.map((h, i) => [h, cells[i]]));
      projects.push({
        id: String(row.project_id ?? "").trim(),
        cost: num(row.cost),
        name: row.name,
        // Several instances publish the official outcome, which lets the
        // repo's own greedy be checked against what a real city actually
        // funded. selected=2 means "funded outside the regular budget".
        selected: row.selected === undefined || row.selected === "" ? null : num(row.selected),
      });
    } else if (section === "VOTES") {
      if (!header) { header = cells.map((c) => c.trim()); continue; }
      const row = Object.fromEntries(header.map((h, i) => [h, cells[i]]));
      const vote = String(row.vote ?? "").trim();
      if (vote === "") continue;
      ballots.push({ approvals: vote.split(",").map((s) => s.trim()).filter(Boolean) });
    }
  }

  return { meta, projects, ballots, budget: num(meta.budget), voteType: meta.vote_type, officialRule: meta.rule };
}

/**
 * Real data is not always internally consistent, and tally.js rejects
 * unknown project ids on purpose. Drop what cannot be tallied and REPORT
 * the drops — an instance that quietly lost 30% of its approvals is not a
 * data point, it is a bug with a number attached.
 */
export function clean(instance) {
  const usable = instance.projects.filter((p) => Number.isFinite(p.cost) && p.cost > 0 && p.id !== "");
  const ids = new Set(usable.map((p) => p.id));

  let droppedApprovals = 0;
  let totalApprovals = 0;
  let emptiedBallots = 0;
  const ballots = [];
  for (const b of instance.ballots) {
    totalApprovals += b.approvals.length;
    const kept = b.approvals.filter((id) => ids.has(id));
    droppedApprovals += b.approvals.length - kept.length;
    if (kept.length === 0) { emptiedBallots++; continue; }
    ballots.push({ approvals: kept });
  }

  return {
    ...instance,
    projects: usable,
    ballots,
    report: {
      droppedProjects: instance.projects.length - usable.length,
      droppedApprovals,
      approvalLossPct: totalApprovals ? (100 * droppedApprovals) / totalApprovals : 0,
      emptiedBallots,
    },
  };
}

/**
 * Whether an instance can carry a fair comparison at all. Excluding on
 * stated, checkable grounds beats quietly running the numbers anyway and
 * reporting a median over a corpus nobody characterized.
 */
export function usability(instance) {
  const reasons = [];
  if (instance.voteType !== "approval") reasons.push(`vote_type is ${instance.voteType}, not approval`);
  if (!Number.isFinite(instance.budget) || instance.budget <= 0) reasons.push("no usable budget in META");
  if (instance.projects.length < 5) reasons.push(`only ${instance.projects.length} projects`);
  if (instance.ballots.length < 100) reasons.push(`only ${instance.ballots.length} ballots`);
  if (instance.report && instance.report.approvalLossPct > 1) {
    reasons.push(`${instance.report.approvalLossPct.toFixed(1)}% of approvals name projects not in the file`);
  }
  const cheapest = Math.min(...instance.projects.map((p) => p.cost));
  if (Number.isFinite(cheapest) && cheapest > instance.budget) reasons.push("nothing is affordable");
  return { usable: reasons.length === 0, reasons };
}
