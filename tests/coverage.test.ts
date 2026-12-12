import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  computeFileMetrics,
  computePatchCoverage,
  FILE_TABLE_BUDGET,
  fitRows,
  deltaIcon,
  fetchChangedFiles,
  htmlTable,
  indexCoverageByFile,
  parseAddedLines,
  renderFileCoverage,
  renderPatchByFile,
  renderReport,
  renderTotalSection,
  statusIcon,
  toLineRanges,
} from "../src/coverage.ts";
import { main } from "../src/coverage-main.ts";
import { gitHub } from "../src/github.ts";

// Minimal FileSummary fixture
function summary(pct: number, covered = Math.round(pct), total = 100) {
  const m = { total, covered, skipped: 0, pct };
  return { lines: m, statements: m, functions: m, branches: m };
}

// Zero-coverage MetricsWithPct fixture for renderReport
const emptyMetrics = {
  lines: { covered: 0, total: 0, pct: 100 },
  statements: { covered: 0, total: 0, pct: 100 },
  functions: { covered: 0, total: 0, pct: 100 },
  branches: { covered: 0, total: 0, pct: 100 },
};

// A synthetic istanbul file-coverage object:
//  line 1 — statement ran (1)         → covered
//  line 2 — statement never ran (0) + a function declared here, never called (0)
//  line 3 — statement ran (5) + an if-branch with one arm taken, one not ([1, 0])
const fileCoverage = {
  path: "/repo/src/a.ts",
  statementMap: {
    0: { start: { line: 1 } },
    1: { start: { line: 2 } },
    2: { start: { line: 3 } },
  },
  s: { 0: 1, 1: 0, 2: 5 },
  fnMap: { 0: { line: 2, decl: { start: { line: 2 } } } },
  f: { 0: 0 },
  branchMap: { 0: { line: 3, loc: { start: { line: 3 } } } },
  b: { 0: [1, 0] },
};

describe("parseAddedLines", () => {
  it("collects added line numbers on the new side of a hunk", () => {
    const patch = [
      "@@ -1,2 +1,3 @@",
      " context",
      "+added one",
      "+added two",
      " trailing",
    ].join("\n");
    expect([...parseAddedLines(patch)].sort((a, b) => a - b)).toEqual([2, 3]);
  });

  it("does not advance the new-side counter for removed lines", () => {
    const patch = ["@@ -1,3 +1,2 @@", " keep", "-removed", "+replacement"].join(
      "\n",
    );
    expect([...parseAddedLines(patch)]).toEqual([2]);
  });

  it("handles multiple hunks", () => {
    const patch = [
      "@@ -1,1 +1,1 @@",
      "+first",
      "@@ -10,1 +20,1 @@",
      "+second",
    ].join("\n");
    expect([...parseAddedLines(patch)].sort((a, b) => a - b)).toEqual([1, 20]);
  });

  it("returns an empty set for an empty patch", () => {
    expect(parseAddedLines("").size).toBe(0);
  });

  it("ignores lines before the first hunk header", () => {
    const patch = [
      "--- a/src/foo.ts",
      "+++ b/src/foo.ts",
      "@@ -1,1 +1,2 @@",
      "+added",
    ].join("\n");
    expect([...parseAddedLines(patch)]).toEqual([1]);
  });
});

describe("indexCoverageByFile", () => {
  it("re-keys absolute coverage paths to repo-relative paths", () => {
    const indexed = indexCoverageByFile({ x: fileCoverage }, "/repo");
    expect(Object.keys(indexed)).toEqual(["src/a.ts"]);
  });
});

describe("computeFileMetrics", () => {
  it("measures each metric against only the changed lines", () => {
    // line 4 is not coverable (no statement) → excluded everywhere
    const { counts, uncoveredLines } = computeFileMetrics(
      fileCoverage,
      new Set([1, 2, 3, 4]),
    );
    expect(counts.lines).toEqual({ covered: 2, total: 3 });
    expect(counts.statements).toEqual({ covered: 2, total: 3 });
    expect(counts.functions).toEqual({ covered: 0, total: 1 });
    expect(counts.branches).toEqual({ covered: 1, total: 2 }); // one arm of two taken
    expect(uncoveredLines).toEqual([2]);
  });

  it("ignores changed lines outside the file's coverage map", () => {
    const { counts } = computeFileMetrics(fileCoverage, new Set([99]));
    for (const m of Object.values(counts)) expect(m.total).toBe(0);
  });
});

describe("deltaIcon", () => {
  it("returns 🟢 when coverage improved", () => {
    expect(deltaIcon(0.5)).toBe("🟢");
    expect(deltaIcon(0.006)).toBe("🟢"); // just above threshold (rounds to +0.01%)
  });

  it("returns 🔵 when coverage is neutral or zero (rounds to ±0.00% at 2dp)", () => {
    expect(deltaIcon(0)).toBe("🔵");
    expect(deltaIcon(0.004)).toBe("🔵"); // rounds to 0.00%
    expect(deltaIcon(-0.004)).toBe("🔵"); // rounds to 0.00%
  });

  it("returns 🟡 when coverage dropped a little (< 1%)", () => {
    expect(deltaIcon(-0.006)).toBe("🟡"); // just below neutral threshold (rounds to -0.01%)
    expect(deltaIcon(-0.5)).toBe("🟡");
    expect(deltaIcon(-0.999)).toBe("🟡"); // just above big-drop threshold
  });

  it("returns 🔴 when coverage dropped a lot (≥ 1%)", () => {
    expect(deltaIcon(-1.0)).toBe("🔴");
    expect(deltaIcon(-5)).toBe("🔴");
  });
});

describe("renderTotalSection", () => {
  it("renders absolute-threshold dots when no base is provided", () => {
    const html = renderTotalSection(summary(85), null);
    expect(html).toContain("🟢"); // 85% ≥ 80
    expect(html).not.toContain("Change");
  });

  it("shows 🟢 and a positive delta when coverage improved", () => {
    const html = renderTotalSection(summary(85), summary(80));
    expect(html).toContain("🟢");
    expect(html).toContain("+5.00%");
    expect(html).toContain("Change");
  });

  it("shows 🔴 and a negative delta when coverage worsened", () => {
    const html = renderTotalSection(summary(75), summary(80));
    expect(html).toContain("🔴");
    expect(html).toContain("-5.00%");
  });

  it("shows 🔵 and ±0.00% when coverage is unchanged", () => {
    const html = renderTotalSection(summary(80), summary(80));
    expect(html).toContain("🔵");
    expect(html).toContain("±0.00%");
  });

  it("shows 🟡 and a small negative delta when coverage dropped slightly", () => {
    const html = renderTotalSection(summary(79.5), summary(80));
    expect(html).toContain("🟡");
    expect(html).toContain("-0.50%");
  });

  it("shows 🔵 and n/a for metrics with no coverable lines", () => {
    const html = renderTotalSection(summary(0, 0, 0), summary(0, 0, 0));
    expect(html).toContain("🔵");
    // every data cell should be n/a
    expect(html.match(/n\/a/g)?.length).toBeGreaterThanOrEqual(4);
  });
});

describe("statusIcon", () => {
  it("returns 🟢 at or above 80%", () => {
    expect(statusIcon(100)).toBe("🟢");
    expect(statusIcon(80)).toBe("🟢");
  });

  it("returns 🟡 between 60% and 79%", () => {
    expect(statusIcon(79)).toBe("🟡");
    expect(statusIcon(60)).toBe("🟡");
  });

  it("returns 🔴 below 60%", () => {
    expect(statusIcon(59)).toBe("🔴");
    expect(statusIcon(0)).toBe("🔴");
  });
});

describe("htmlTable", () => {
  it("renders a row with percentage and covered/total", () => {
    const html = htmlTable([
      { label: "Lines", pct: 85, covered: 85, total: 100 },
    ]);
    expect(html).toContain("🟢");
    expect(html).toContain("85.00%");
    expect(html).toContain("85 / 100");
    expect(html).toContain("Lines");
  });

  it("renders n/a and 🔵 for rows with no coverable items", () => {
    const html = htmlTable([
      { label: "Functions", pct: 0, covered: 0, total: 0 },
    ]);
    expect(html).toContain("🔵");
    expect(html).toContain("n/a");
    expect(html).not.toContain("0.00%");
  });
});

describe("renderFileCoverage", () => {
  const fileSummary = summary(78, 7, 9);
  const summaryJson = { "src/foo.ts": fileSummary };

  it("returns null when no changed files have coverage data", () => {
    expect(
      renderFileCoverage({
        summaryJson,
        changedFiles: ["src/untracked.ts"],
        repo: undefined,
        sha: undefined,
      }),
    ).toBeNull();
  });

  it("renders a file row with plain code tag when repo/sha are absent", () => {
    const html = renderFileCoverage({
      summaryJson,
      changedFiles: ["src/foo.ts"],
      repo: undefined,
      sha: undefined,
    });
    expect(html).toContain("<code>src/foo.ts</code>");
    expect(html).toContain("Touched files");
  });

  it("renders a file link when repo and sha are provided", () => {
    const html = renderFileCoverage({
      summaryJson,
      changedFiles: ["src/foo.ts"],
      repo: "owner/repo",
      sha: "abc123",
    });
    expect(html).toContain(
      `<a href="https://github.com/owner/repo/blob/abc123/src/foo.ts">src/foo.ts</a>`,
    );
  });

  it("percent-encodes special characters in the file path while preserving slashes", () => {
    const specialSummary = {
      "src/app/(frontend)/email-preview/[volume]/[day]/route.ts":
        summaryJson["src/foo.ts"],
    };
    const html = renderFileCoverage({
      summaryJson: specialSummary,
      changedFiles: [
        "src/app/(frontend)/email-preview/[volume]/[day]/route.ts",
      ],
      repo: "owner/repo",
      sha: "abc123",
    });
    expect(html).toContain(
      `href="https://github.com/owner/repo/blob/abc123/src/app/(frontend)/email-preview/%5Bvolume%5D/%5Bday%5D/route.ts"`,
    );
    // display text keeps the raw, human-readable path
    expect(html).toContain(
      ">src/app/(frontend)/email-preview/[volume]/[day]/route.ts</a>",
    );
  });

  it("does not include an uncovered-lines column", () => {
    const html = renderFileCoverage({
      summaryJson,
      changedFiles: ["src/foo.ts"],
      repo: undefined,
      sha: undefined,
    });
    expect(html).not.toContain("Uncovered");
  });

  it("renders n/a for a metric whose total is zero", () => {
    const zeroFunctions = {
      "src/foo.ts": {
        lines: { total: 9, covered: 7, skipped: 0, pct: 78 },
        statements: { total: 13, covered: 10, skipped: 0, pct: 77 },
        functions: { total: 0, covered: 0, skipped: 0, pct: 100 },
        branches: { total: 14, covered: 13, skipped: 0, pct: 93 },
      },
    };
    const html = renderFileCoverage({
      summaryJson: zeroFunctions,
      changedFiles: ["src/foo.ts"],
      repo: undefined,
      sha: undefined,
    });
    expect(html).toContain("n/a");
  });
});

describe("toLineRanges", () => {
  it("collapses consecutive numbers into a single range", () => {
    expect(toLineRanges([5, 6, 7])).toEqual([{ start: 5, end: 7 }]);
  });

  it("keeps non-adjacent numbers as separate ranges", () => {
    expect(toLineRanges([5, 6, 7, 10, 11, 20])).toEqual([
      { start: 5, end: 7 },
      { start: 10, end: 11 },
      { start: 20, end: 20 },
    ]);
  });

  it("sorts and de-dupes before ranging", () => {
    expect(toLineRanges([7, 5, 6, 6])).toEqual([{ start: 5, end: 7 }]);
  });

  it("returns an empty array for no lines", () => {
    expect(toLineRanges([])).toEqual([]);
  });
});

describe("fitRows", () => {
  it("keeps every row that fits", () => {
    expect(fitRows(["a", "b"], 3, 10)).toEqual(["a", "b"]);
  });

  it("counts the rows that don't fit, keeping the first ones", () => {
    const rows = fitRows(["aaaa", "bbbb", "cccc"], 4, 8);
    expect(rows.slice(0, 1)).toEqual(["aaaa"]);
    expect(rows[1]).toContain('colspan="4"');
    expect(rows[1]).toContain("…and 2 more files");
  });
});

describe("the per-file tables on a PR touching hundreds of files", () => {
  const files = Array.from(
    { length: 400 },
    (_, i) => `src/components/feature-${i}/Component.tsx`,
  );

  it("stay within the budget, least-covered files first", () => {
    const summaryJson = Object.fromEntries(
      files.map((file, i) => [file, summary(i % 100)]),
    );
    const html = renderFileCoverage({
      summaryJson,
      changedFiles: files,
      repo: "owner/repo",
      sha: "abc123",
    })!;
    expect(html.length).toBeLessThan(FILE_TABLE_BUDGET + 1000);
    expect(html).toMatch(/…and \d+ more files/);
    expect(html).toContain(">src/components/feature-0/Component.tsx<");
    expect(html).not.toContain(">src/components/feature-99/Component.tsx<");
  });

  it("cap patch coverage by file too", () => {
    const html = renderPatchByFile({
      files: files.map((file) => ({
        file,
        lines: { covered: 0, total: 50, pct: 0 },
        uncovered: Array.from({ length: 25 }, (_, i) => i * 2 + 1),
      })),
      repo: "owner/repo",
      sha: "abc123",
    })!;
    expect(html.length).toBeLessThan(FILE_TABLE_BUDGET + 1000);
    expect(html).toMatch(/…and \d+ more files/);
  });
});

describe("renderPatchByFile", () => {
  it("returns null when there are no touched files with coverable patch lines", () => {
    expect(
      renderPatchByFile({ files: [], repo: undefined, sha: undefined }),
    ).toBeNull();
  });

  it("renders per-file patch coverage and uncovered ranges as plain text without repo/sha", () => {
    const html = renderPatchByFile({
      files: [
        {
          file: "src/foo.ts",
          lines: { covered: 6, total: 10, pct: 60 },
          uncovered: [5, 6, 7, 10],
        },
      ],
      repo: undefined,
      sha: undefined,
    });
    expect(html).toContain("<code>src/foo.ts</code>");
    expect(html).toContain("Patch coverage");
    expect(html).toContain("60% 6/10"); // per-file patch line coverage
    expect(html).toContain("5-7, 10"); // uncovered subset
    expect(html).not.toContain("<a href");
  });

  it("lists a fully-covered touched file with an em-dash for uncovered lines", () => {
    const html = renderPatchByFile({
      files: [
        {
          file: "src/foo.ts",
          lines: { covered: 8, total: 8, pct: 100 },
          uncovered: [],
        },
      ],
      repo: undefined,
      sha: undefined,
    });
    expect(html).toContain("100% 8/8");
    expect(html).toContain("—");
    expect(html).toContain("🟢");
  });

  it("links a multi-line range to a GitHub line range", () => {
    const html = renderPatchByFile({
      files: [
        {
          file: "src/foo.ts",
          lines: { covered: 0, total: 3, pct: 0 },
          uncovered: [5, 6, 7],
        },
      ],
      repo: "owner/repo",
      sha: "abc123",
    });
    expect(html).toContain(
      `<a href="https://github.com/owner/repo/blob/abc123/src/foo.ts#L5-L7">5-7</a>`,
    );
  });

  it("links a single uncovered line to a single-line anchor", () => {
    const html = renderPatchByFile({
      files: [
        {
          file: "src/foo.ts",
          lines: { covered: 0, total: 1, pct: 0 },
          uncovered: [42],
        },
      ],
      repo: "owner/repo",
      sha: "abc123",
    });
    expect(html).toContain(
      `<a href="https://github.com/owner/repo/blob/abc123/src/foo.ts#L42">42</a>`,
    );
  });

  it("percent-encodes special characters in linked file paths and ranges", () => {
    const file = "src/app/(frontend)/[volume]/route.ts";
    const html = renderPatchByFile({
      files: [
        { file, lines: { covered: 0, total: 1, pct: 0 }, uncovered: [42] },
      ],
      repo: "owner/repo",
      sha: "abc123",
    });
    const encoded = "src/app/(frontend)/%5Bvolume%5D/route.ts";
    // file-name link
    expect(html).toContain(
      `href="https://github.com/owner/repo/blob/abc123/${encoded}"`,
    );
    // uncovered-line range link
    expect(html).toContain(
      `href="https://github.com/owner/repo/blob/abc123/${encoded}#L42"`,
    );
  });
});

describe("renderReport", () => {
  it("always includes the patch coverage section", () => {
    const html = renderReport({
      total: null,
      baseTotal: null,
      summaryJson: null,
      metrics: emptyMetrics,
      files: [],
      changedFiles: [],
      repo: undefined,
      sha: undefined,
    });
    expect(html).toContain("Patch coverage");
  });

  it("omits the project total section when total is null", () => {
    const html = renderReport({
      total: null,
      baseTotal: null,
      summaryJson: null,
      metrics: emptyMetrics,
      files: [],
      changedFiles: [],
      repo: undefined,
      sha: undefined,
    });
    expect(html).not.toContain("Project total");
  });

  it("includes the project total section when total is provided", () => {
    const html = renderReport({
      total: summary(75),
      baseTotal: null,
      summaryJson: null,
      metrics: emptyMetrics,
      files: [],
      changedFiles: [],
      repo: undefined,
      sha: undefined,
    });
    expect(html).toContain("Project total");
  });

  it("includes the file coverage section when changed files have summary data", () => {
    const html = renderReport({
      total: summary(75),
      baseTotal: null,
      summaryJson: { "src/foo.ts": summary(78) },
      metrics: emptyMetrics,
      files: [],
      changedFiles: ["src/foo.ts"],
      repo: undefined,
      sha: undefined,
    });
    expect(html).toContain("Touched files");
    expect(html).toContain("src/foo.ts");
  });

  it("lists uncovered patch lines as ranges under the patch coverage section", () => {
    const html = renderReport({
      total: summary(75),
      baseTotal: null,
      summaryJson: { "src/foo.ts": summary(78) },
      metrics: emptyMetrics,
      files: [
        {
          file: "src/foo.ts",
          lines: { covered: 0, total: 4, pct: 0 },
          uncovered: [5, 6, 7, 12],
        },
      ],
      changedFiles: ["src/foo.ts"],
      repo: undefined,
      sha: undefined,
    });
    const patchIdx = html.indexOf("Patch coverage");
    expect(patchIdx).toBeGreaterThanOrEqual(0);
    expect(html).toContain("Patch coverage by file");
    // the ranges render after the patch coverage heading
    expect(html.indexOf("5-7, 12")).toBeGreaterThan(patchIdx);
  });

  it("omits the file coverage section when no changed files have summary data", () => {
    const html = renderReport({
      total: summary(75),
      baseTotal: null,
      summaryJson: { "src/foo.ts": summary(78) },
      metrics: emptyMetrics,
      files: [],
      changedFiles: ["src/untracked.ts"],
      repo: undefined,
      sha: undefined,
    });
    expect(html).not.toContain("Touched files");
  });
});

describe("computePatchCoverage", () => {
  it("aggregates metrics and computes percentages", () => {
    const result = computePatchCoverage(
      { "src/a.ts": fileCoverage },
      { "src/a.ts": new Set([1, 2, 3]) },
    );
    expect(result.metrics.lines.pct).toBeCloseTo(66.67, 1);
    expect(result.metrics.branches.pct).toBe(50);
    expect(result.files).toEqual([
      {
        file: "src/a.ts",
        lines: { covered: 2, total: 3, pct: (2 / 3) * 100 },
        uncovered: [2],
      },
    ]);
  });

  it("ignores files that were not instrumented and reports 100%", () => {
    const result = computePatchCoverage(
      { "src/a.ts": fileCoverage },
      { "src/untracked.ts": new Set([1, 2]) },
    );
    expect(result.metrics.lines.total).toBe(0);
    expect(result.metrics.lines.pct).toBe(100);
    expect(result.files).toEqual([]);
  });
});

// ─── GitHub API helpers ────────────────────────────────────────────────────────

/** GitHub's answer: JSON, with a Link header to the next page when `next` is given. */
function mockRes(body: unknown, status = 200, next?: number) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (next)
    headers.link = `<https://api.github.com/repos/owner/repo/pulls/1/files?per_page=100&page=${next}>; rel="next"`;
  return new Response(JSON.stringify(body), { status, headers });
}

const target = { owner: "owner", repo: "repo", prNumber: 1 };

describe("fetchChangedFiles", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => vi.unstubAllGlobals());

  it("returns added lines keyed by filename", async () => {
    const files = [
      {
        status: "modified",
        patch: "@@ -1,1 +1,2 @@\n+new line",
        filename: "src/a.ts",
      },
    ];
    vi.mocked(fetch).mockResolvedValueOnce(mockRes(files));
    const result = await fetchChangedFiles(gitHub({ token: "tok" }), target);
    expect(result["src/a.ts"]!.has(1)).toBe(true);
  });

  it("skips removed files and files without a patch (e.g. binary files)", async () => {
    const files = [
      {
        status: "removed",
        patch: "@@ -1,1 +0,0 @@\n-gone",
        filename: "src/gone.ts",
      },
      { status: "modified", filename: "image.png" },
    ];
    vi.mocked(fetch).mockResolvedValueOnce(mockRes(files));
    const result = await fetchChangedFiles(
      gitHub({ token: undefined }),
      target,
    );
    expect(Object.keys(result)).toHaveLength(0);
  });

  it("paginates through multiple pages", async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => ({
      status: "modified",
      patch: "@@ -1,1 +1,1 @@\n+x",
      filename: `src/f${i}.ts`,
    }));
    const page2 = [
      {
        status: "modified",
        patch: "@@ -1,1 +1,1 @@\n+x",
        filename: "src/last.ts",
      },
    ];
    vi.mocked(fetch)
      .mockResolvedValueOnce(mockRes(page1, 200, 2))
      .mockResolvedValueOnce(mockRes(page2));
    const result = await fetchChangedFiles(gitHub({ token: "tok" }), target);
    expect(Object.keys(result)).toHaveLength(101);
    expect(String(vi.mocked(fetch).mock.calls[1]![0])).toContain("page=2");
  });

  it("throws with GitHub's answer on a non-ok response", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      mockRes({ message: "Not Found" }, 404),
    );
    await expect(
      fetchChangedFiles(gitHub({ token: "tok" }), target),
    ).rejects.toMatchObject({
      status: 404,
      message: expect.stringContaining("Not Found"),
    });
  });
});

describe("the coverage action", () => {
  let dir: string;
  let env: NodeJS.ProcessEnv;
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "coverage-action-"));
    writeFileSync(
      join(dir, "event.json"),
      JSON.stringify({ pull_request: { number: 1 } }),
    );
    writeFileSync(join(dir, "summary.md"), "");
    vi.stubGlobal("fetch", vi.fn());
    log.mockClear();
    env = {
      GITHUB_REPOSITORY: "owner/repo",
      GITHUB_SHA: "abc123",
      GITHUB_EVENT_PATH: join(dir, "event.json"),
      GITHUB_STEP_SUMMARY: join(dir, "summary.md"),
      "INPUT_COVERAGE-FINAL": join(dir, "coverage-final.json"),
      "INPUT_COVERAGE-SUMMARY": join(dir, "coverage-summary.json"),
      INPUT_ROOT: "/repo",
      INPUT_TOKEN: "tok",
    };
  });
  afterEach(() => {
    rmSync(dir, { recursive: true });
    vi.unstubAllGlobals();
  });

  it("does nothing outside a pull request", async () => {
    writeFileSync(join(dir, "event.json"), JSON.stringify({ push: {} }));
    await main(env);
    expect(fetch).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("Not a pull request"),
    );
  });

  it("warns and posts nothing when coverage-final.json is missing", async () => {
    await main(env);
    expect(fetch).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(/^::warning::.*not found/),
    );
  });

  it("writes the report to the job summary and posts nothing without a token", async () => {
    writeFileSync(
      join(dir, "coverage-final.json"),
      JSON.stringify({ a: fileCoverage }),
    );
    writeFileSync(
      join(dir, "coverage-summary.json"),
      JSON.stringify({ total: summary(50), "/repo/src/a.ts": summary(50) }),
    );
    vi.mocked(fetch).mockResolvedValueOnce(
      mockRes([
        {
          status: "modified",
          filename: "src/a.ts",
          patch: "@@ -0,0 +1,3 @@\n+a\n+b\n+c",
        },
      ]),
    );
    await main({ ...env, INPUT_TOKEN: "" });
    const report = readFileSync(join(dir, "summary.md"), "utf8");
    expect(report).toContain("<h2>Coverage Report</h2>");
    expect(report).toContain("src/a.ts");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(
      "::warning::No token, so the coverage section wasn't posted.",
    );
  });
});
