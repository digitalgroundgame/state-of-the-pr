// The coverage report: project total (with the change from the base branch when a
// base summary is given), whole-file coverage of the files the PR touches, and patch
// coverage (lines added or modified in the PR's diff).
//
// Coverage data comes from coverage-summary.json and coverage-final.json (istanbul
// format, as Vitest's v8 or istanbul provider writes with the `json-summary` and
// `json` reporters). Changed lines come from the PR "files" API's per-file `patch`
// hunks. It is informational and never fails the build.

import { relative, sep } from "node:path";

import type { GitHub } from "./github.ts";
import type { Target } from "./action.ts";

// ─── Istanbul types ───────────────────────────────────────────────────────────

interface IstanbulLoc {
  start?: { line: number };
  loc?: { start?: { line: number } };
  line?: number;
}

export interface IstanbulFileCoverage {
  path: string;
  statementMap: Record<string, IstanbulLoc>;
  s: Record<string, number>;
  fnMap: Record<string, { line?: number; decl?: { start?: { line: number } } }>;
  f: Record<string, number>;
  branchMap: Record<string, IstanbulLoc>;
  b: Record<string, number[]>;
}

interface SummaryMetric {
  total: number;
  covered: number;
  skipped: number;
  pct: number;
}

export interface FileSummary {
  lines: SummaryMetric;
  statements: SummaryMetric;
  functions: SummaryMetric;
  branches: SummaryMetric;
}

interface CoverageSummaryJson {
  total: FileSummary;
  [file: string]: FileSummary;
}

// ─── Internal types ───────────────────────────────────────────────────────────

interface MetricCounts {
  covered: number;
  total: number;
}

interface Metrics {
  lines: MetricCounts;
  statements: MetricCounts;
  functions: MetricCounts;
  branches: MetricCounts;
}

interface MetricsWithPct extends Metrics {
  lines: MetricCounts & { pct: number };
  statements: MetricCounts & { pct: number };
  functions: MetricCounts & { pct: number };
  branches: MetricCounts & { pct: number };
}

type MetricKey = keyof Metrics;

// ─── Constants ────────────────────────────────────────────────────────────────

const METRICS: MetricKey[] = ["lines", "statements", "functions", "branches"];
const LABELS: Record<MetricKey, string> = {
  lines: "Lines",
  statements: "Statements",
  functions: "Functions",
  branches: "Branches",
};

// ─── Pure helpers (exported for unit tests) ───────────────────────────────────

/**
 * Parse a unified-diff `patch` (as returned by the GitHub PR files API) into the
 * set of line numbers added/modified on the NEW side of the file.
 */
export function parseAddedLines(patch: string): Set<number> {
  const added = new Set<number>();
  if (!patch) return added;
  let newLine = 0;
  let inHunk = false;
  for (const line of patch.split("\n")) {
    const header = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (header) {
      newLine = Number(header[1]);
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith("+")) {
      added.add(newLine);
      newLine++;
    } else if (line.startsWith("-") || line.startsWith("\\")) {
      // removed line / "No newline at end of file" — no advance on the new side
    } else {
      // context line
      newLine++;
    }
  }
  return added;
}

export function toLineRanges(
  lines: number[],
): { start: number; end: number }[] {
  const sorted = [...new Set(lines)].sort((a, z) => a - z);
  const ranges: { start: number; end: number }[] = [];
  for (const n of sorted) {
    const last = ranges[ranges.length - 1];
    if (last && n === last.end + 1) last.end = n;
    else ranges.push({ start: n, end: n });
  }
  return ranges;
}

/**
 * Re-key an istanbul coverage-final.json (keyed by absolute path) by repo-relative
 * path so it lines up with the filenames GitHub's PR file list returns.
 */
export function indexCoverageByFile(
  finalJson: Record<string, IstanbulFileCoverage>,
  root: string,
): Record<string, IstanbulFileCoverage> {
  const out: Record<string, IstanbulFileCoverage> = {};
  for (const fc of Object.values(finalJson)) {
    out[relative(root, fc.path).split(sep).join("/")] = fc;
  }
  return out;
}

const emptyCounts = (): Metrics => ({
  lines: { covered: 0, total: 0 },
  statements: { covered: 0, total: 0 },
  functions: { covered: 0, total: 0 },
  branches: { covered: 0, total: 0 },
});

/**
 * Compute line/statement/function/branch coverage for a single file, restricted to
 * `addedLines`. Mirrors istanbul's own metric definitions so the patch numbers are
 * directly comparable to the project total. Returns per-metric counts plus the
 * coverable changed lines that ran zero times (for the "uncovered lines" detail).
 */
export function computeFileMetrics(
  fc: IstanbulFileCoverage,
  addedLines: Set<number>,
): { counts: Metrics; uncoveredLines: number[] } {
  const counts = emptyCounts();
  const uncoveredLines: number[] = [];
  const {
    statementMap = {},
    s = {},
    fnMap = {},
    f = {},
    branchMap = {},
    b = {},
  } = fc;

  // Lines: coverable when a statement starts on them; covered when any such
  // statement ran. Build a line → max-hits map from statements, as istanbul does.
  const lineHits = new Map<number, number>();
  for (const [id, loc] of Object.entries(statementMap)) {
    const line = loc.start?.line;
    if (line == null) continue;
    lineHits.set(line, Math.max(lineHits.get(line) ?? 0, s[id] ?? 0));
  }
  for (const line of addedLines) {
    if (!lineHits.has(line)) continue;
    counts.lines.total++;
    if ((lineHits.get(line) ?? 0) > 0) counts.lines.covered++;
    else uncoveredLines.push(line);
  }

  // Statements: counted on their start line.
  for (const [id, loc] of Object.entries(statementMap)) {
    if (!addedLines.has(loc.start?.line ?? -1)) continue;
    counts.statements.total++;
    if ((s[id] ?? 0) > 0) counts.statements.covered++;
  }

  // Functions: counted on their declaration line.
  for (const [id, fn] of Object.entries(fnMap)) {
    if (!addedLines.has(fn.line ?? fn.decl?.start?.line ?? -1)) continue;
    counts.functions.total++;
    if ((f[id] ?? 0) > 0) counts.functions.covered++;
  }

  // Branches: each arm counts individually, on the branch's line.
  for (const [id, br] of Object.entries(branchMap)) {
    if (!addedLines.has(br.line ?? br.loc?.start?.line ?? -1)) continue;
    for (const armHits of b[id] ?? []) {
      counts.branches.total++;
      if (armHits > 0) counts.branches.covered++;
    }
  }

  uncoveredLines.sort((a, z) => a - z);
  return { counts, uncoveredLines };
}

/** Aggregate patch coverage across every changed file. */
export function computePatchCoverage(
  coverageByFile: Record<string, IstanbulFileCoverage>,
  addedLinesByFile: Record<string, Set<number>>,
): {
  metrics: MetricsWithPct;
  files: {
    file: string;
    lines: MetricCounts & { pct: number };
    uncovered: number[];
  }[];
} {
  const metrics = emptyCounts() as MetricsWithPct;
  const files: {
    file: string;
    lines: MetricCounts & { pct: number };
    uncovered: number[];
  }[] = [];
  for (const [file, addedLines] of Object.entries(addedLinesByFile)) {
    const fc = coverageByFile[file];
    if (!fc) continue; // not instrumented (non-source, excluded, or generated)
    const { counts, uncoveredLines } = computeFileMetrics(fc, addedLines);
    for (const k of METRICS) {
      metrics[k].covered += counts[k].covered;
      metrics[k].total += counts[k].total;
    }
    // Every touched file with coverable patch lines, covered or not — a file whose
    // patch changed only non-executable lines (comments, blanks) has nothing to report.
    const { covered, total } = counts.lines;
    if (total > 0) {
      files.push({
        file,
        lines: { covered, total, pct: (covered / total) * 100 },
        uncovered: uncoveredLines,
      });
    }
  }
  // Worst-covered first so gaps surface at the top; stable tie-break by path.
  files.sort((a, z) => a.lines.pct - z.lines.pct || (a.file < z.file ? -1 : 1));
  for (const k of METRICS) {
    metrics[k].pct =
      metrics[k].total === 0
        ? 100
        : (metrics[k].covered / metrics[k].total) * 100;
  }
  return { metrics, files };
}

// ─── GitHub API ───────────────────────────────────────────────────────────────

/** The lines each file of the PR adds or changes, by repo-relative path. */
export async function fetchChangedFiles(
  github: GitHub,
  { owner, repo, prNumber }: Target,
): Promise<Record<string, Set<number>>> {
  const files = await github.paginate<{
    filename: string;
    status: string;
    patch?: string;
  }>(`/repos/${owner}/${repo}/pulls/${prNumber}/files?per_page=100`);
  const byFile: Record<string, Set<number>> = {};
  for (const f of files) {
    if (f.status === "removed" || !f.patch) continue;
    byFile[f.filename] = parseAddedLines(f.patch);
  }
  return byFile;
}

// ─── Rendering ────────────────────────────────────────────────────────────────

const TABLE_HEADER = `<table>
 <thead><tr>
  <th align="center">Status</th>
  <th align="left">Category</th>
  <th align="right">Percentage</th>
  <th align="right">Covered / Total</th>
 </tr></thead>
 <tbody>`;

const TABLE_FOOTER = ` </tbody>
</table>`;

export function statusIcon(pct: number): string {
  if (pct >= 80) return "🟢";
  if (pct >= 60) return "🟡";
  return "🔴";
}

export function htmlTable(
  rows: { label: string; pct: number; covered: number; total: number }[],
): string {
  const rowHtml = rows
    .map(
      ({ label, pct, covered, total }) =>
        `  <tr>
   <td align="center">${total === 0 ? "🔵" : statusIcon(pct)}</td>
   <td align="left">${label}</td>
   <td align="right">${total === 0 ? "n/a" : `${pct.toFixed(2)}%`}</td>
   <td align="right">${total === 0 ? "n/a" : `${covered} / ${total}`}</td>
  </tr>`,
    )
    .join("\n");
  return `${TABLE_HEADER}\n${rowHtml}\n${TABLE_FOOTER}`;
}

export function deltaIcon(delta: number): string {
  if (delta > 0.005) return "🟢";
  if (delta >= -0.005) return "🔵";
  if (delta > -1.0) return "🟡";
  return "🔴";
}

export function renderTotalSection(
  total: FileSummary,
  baseTotal: FileSummary | null,
): string {
  if (!baseTotal) {
    const rows = METRICS.map((k) => ({ label: LABELS[k], ...total[k] }));
    return `<h3>Project total</h3>\n${htmlTable(rows)}`;
  }

  const header = `<table>
 <thead><tr>
  <th align="center">Status</th>
  <th align="left">Category</th>
  <th align="right">Percentage</th>
  <th align="right">Covered / Total</th>
  <th align="right">Change</th>
 </tr></thead>
 <tbody>`;

  const bodyRows = METRICS.map((k) => {
    const { pct, covered, total: tot } = total[k];
    const delta = pct - baseTotal[k].pct;
    const icon = tot === 0 ? "🔵" : deltaIcon(delta);
    const deltaStr =
      tot === 0
        ? "n/a"
        : Math.abs(delta) < 0.005
          ? "±0.00%"
          : `${delta > 0 ? "+" : ""}${delta.toFixed(2)}%`;
    return `  <tr>
   <td align="center">${icon}</td>
   <td align="left">${LABELS[k]}</td>
   <td align="right">${tot === 0 ? "n/a" : `${pct.toFixed(2)}%`}</td>
   <td align="right">${tot === 0 ? "n/a" : `${covered} / ${tot}`}</td>
   <td align="right">${deltaStr}</td>
  </tr>`;
  }).join("\n");

  return `<h3>Project total</h3>\n${header}\n${bodyRows}\n${TABLE_FOOTER}`;
}

function blobUrl(
  repo: string,
  sha: string,
  file: string,
  fragment = "",
): string {
  const path = file.split("/").map(encodeURIComponent).join("/");
  return `https://github.com/${repo}/blob/${sha}/${path}${fragment}`;
}

/**
 * Characters each per-file table may use. GitHub caps a comment at 65,536 and this
 * report shares one with other sections, so a PR touching many files shows its
 * least-covered ones and counts the rest.
 */
export const FILE_TABLE_BUDGET = 20_000;

/** As many rows as fit in `budget` characters, then one saying how many didn't. */
export function fitRows(
  rows: string[],
  columns: number,
  budget = FILE_TABLE_BUDGET,
): string[] {
  const shown: string[] = [];
  let used = 0;
  for (const row of rows) {
    if (used + row.length > budget) break;
    shown.push(row);
    used += row.length + 1;
  }
  const hidden = rows.length - shown.length;
  if (hidden === 0) return shown;
  return [
    ...shown,
    `  <tr><td colspan="${columns}"><em>…and ${hidden} more ${hidden === 1 ? "file" : "files"}, not shown to keep this comment under GitHub's size limit.</em></td></tr>`,
  ];
}

export function renderFileCoverage({
  summaryJson,
  changedFiles,
  repo,
  sha,
}: {
  summaryJson: Record<string, FileSummary>;
  changedFiles: string[];
  repo: string | undefined;
  sha: string | undefined;
}): string | null {
  const rows: string[] = [];
  // Least-covered first, so the files that need tests are the ones that fit.
  const touched = changedFiles
    .filter((file) => summaryJson[file])
    .sort((a, z) => summaryJson[a]!.lines.pct - summaryJson[z]!.lines.pct);
  for (const file of touched) {
    const fc = summaryJson[file]!;
    const cell = (m: keyof FileSummary) =>
      fc[m].total === 0
        ? "n/a"
        : `${Math.round(fc[m].pct)}% ${fc[m].covered}/${fc[m].total}`;
    const fileLink =
      repo && sha
        ? `<a href="${blobUrl(repo, sha, file)}">${file}</a>`
        : `<code>${file}</code>`;
    rows.push(
      `  <tr>
   <td align="left">${fileLink}</td>
   <td align="right">${cell("lines")}</td>
   <td align="right">${cell("statements")}</td>
   <td align="right">${cell("functions")}</td>
   <td align="right">${cell("branches")}</td>
  </tr>`,
    );
  }
  if (rows.length === 0) return null;
  const table = `<table>
 <thead><tr>
  <th align="left">File</th>
  <th align="right">Lines</th>
  <th align="right">Statements</th>
  <th align="right">Functions</th>
  <th align="right">Branches</th>
 </tr></thead>
 <tbody>
${fitRows(rows, 5).join("\n")}
 </tbody>
</table>`;
  return `<details><summary>Touched files — whole-file coverage</summary>\n${table}\n</details>`;
}

function renderRanges(
  file: string,
  lines: number[],
  repo: string | undefined,
  sha: string | undefined,
): string {
  return toLineRanges(lines)
    .map(({ start, end }) => {
      const label = start === end ? `${start}` : `${start}-${end}`;
      if (!repo || !sha) return label;
      const fragment = start === end ? `#L${start}` : `#L${start}-L${end}`;
      return `<a href="${blobUrl(repo, sha, file, fragment)}">${label}</a>`;
    })
    .join(", ");
}

/**
 * Per-file patch line coverage (covered / total of the file's coverable patch lines)
 */
export function renderPatchByFile({
  files,
  repo,
  sha,
}: {
  files: {
    file: string;
    lines: MetricCounts & { pct: number };
    uncovered: number[];
  }[];
  repo: string | undefined;
  sha: string | undefined;
}): string | null {
  if (files.length === 0) return null;
  const rows = files.map(({ file, lines, uncovered }) => {
    const fileLink =
      repo && sha
        ? `<a href="${blobUrl(repo, sha, file)}">${file}</a>`
        : `<code>${file}</code>`;
    const coverage = `${Math.round(lines.pct)}% ${lines.covered}/${lines.total}`;
    const uncoveredCell =
      uncovered.length === 0 ? "—" : renderRanges(file, uncovered, repo, sha);
    return `  <tr>
   <td align="center">${statusIcon(lines.pct)}</td>
   <td align="left">${fileLink}</td>
   <td align="right">${coverage}</td>
   <td align="left">${uncoveredCell}</td>
  </tr>`;
  });
  return `<table>
 <thead><tr>
  <th align="center">Status</th>
  <th align="left">File</th>
  <th align="right">Patch coverage</th>
  <th align="left">Uncovered lines</th>
 </tr></thead>
 <tbody>
${fitRows(rows, 4).join("\n")}
 </tbody>
</table>`;
}

export function renderReport({
  total,
  baseTotal,
  summaryJson,
  metrics,
  files,
  changedFiles,
  repo,
  sha,
}: {
  total: FileSummary | null;
  baseTotal: FileSummary | null;
  summaryJson: Record<string, FileSummary> | null;
  metrics: MetricsWithPct;
  files: {
    file: string;
    lines: MetricCounts & { pct: number };
    uncovered: number[];
  }[];
  changedFiles: string[];
  repo: string | undefined;
  sha: string | undefined;
}): string {
  const rows = METRICS.map((k) => ({ label: LABELS[k], ...metrics[k] }));
  const fileCoverage =
    summaryJson && changedFiles
      ? renderFileCoverage({ summaryJson, changedFiles, repo, sha })
      : null;
  const patchByFile = renderPatchByFile({ files, repo, sha });
  const parts = [
    "<h2>Coverage Report</h2>",
    ...(total ? ["", renderTotalSection(total, baseTotal)] : []),
    ...(fileCoverage ? ["", fileCoverage] : []),
    "",
    "<h3>Patch coverage</h3>",
    "<p>Lines added or modified in this PR.</p>",
    htmlTable(rows),
    ...(patchByFile ? ["", "<p>Patch coverage by file:</p>", patchByFile] : []),
  ];
  return parts.join("\n");
}
