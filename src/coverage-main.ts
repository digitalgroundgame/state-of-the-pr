// The coverage action: renders the coverage report and posts it as a section of the
// PR's shared comment.

import { existsSync, readFileSync } from "node:fs";
import { relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { appendSummary, input, log, target } from "./action.ts";
import {
  computePatchCoverage,
  fetchChangedFiles,
  indexCoverageByFile,
  renderReport,
  type FileSummary,
  type IstanbulFileCoverage,
} from "./coverage.ts";
import { gitHub } from "./github.ts";
import { post } from "./section.ts";

function readJson<T>(path: string): T | null {
  return path && existsSync(path)
    ? (JSON.parse(readFileSync(path, "utf8")) as T)
    : null;
}

export async function main(
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const section = input("section", env) || "coverage";
  const finalPath =
    input("coverage-final", env) || "coverage/coverage-final.json";
  const summaryPath =
    input("coverage-summary", env) || "coverage/coverage-summary.json";
  const basePath = input("base-coverage-summary", env);
  const root = input("root", env) || env.GITHUB_WORKSPACE || process.cwd();

  const where = target(env);
  if (!where) {
    log.notice("Not a pull request, so there's no coverage report.");
    return;
  }
  const final = readJson<Record<string, IstanbulFileCoverage>>(finalPath);
  if (!final) {
    log.warning(
      `${finalPath} not found, so there's no coverage report. Run the tests with coverage first.`,
    );
    return;
  }
  const summary = readJson<Record<string, FileSummary>>(summaryPath);
  if (!summary)
    log.warning(
      `${summaryPath} not found, so the report leaves out the totals.`,
    );
  const base = basePath
    ? readJson<Record<string, FileSummary>>(basePath)
    : null;
  if (basePath && !base)
    log.warning(`${basePath} not found, so the report shows no change.`);

  const github = gitHub({ token: input("token", env) || undefined });
  const addedLinesByFile = await fetchChangedFiles(github, where);
  const { metrics, files } = computePatchCoverage(
    indexCoverageByFile(final, root),
    addedLinesByFile,
  );
  // Summary keys are absolute paths, like coverage-final.json's.
  const summaryByFile = summary
    ? Object.fromEntries(
        Object.entries(summary)
          .filter(([key]) => key !== "total")
          .map(([key, value]) => [
            relative(root, key).split(sep).join("/"),
            value,
          ]),
      )
    : null;
  const report = renderReport({
    total: summary?.total ?? null,
    baseTotal: base?.total ?? null,
    summaryJson: summaryByFile,
    metrics,
    files,
    changedFiles: Object.keys(addedLinesByFile),
    repo: `${where.owner}/${where.repo}`,
    sha: input("sha", env) || env.GITHUB_SHA,
  });
  log.info(
    metrics.lines.total === 0
      ? "Patch coverage: n/a (no executable changed lines)"
      : `Patch coverage: lines ${metrics.lines.pct.toFixed(2)}%`,
  );
  appendSummary(report, env);
  await post(section, report, env);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err: Error) => {
    const failing = input("fail-on-error") === "true";
    console.log(
      `::${failing ? "error" : "warning"}::Coverage report failed: ${err.message}`,
    );
    if (failing) process.exitCode = 1;
  });
}
