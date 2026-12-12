// What a JavaScript action reads from and writes to the runner, without @actions/core:
// inputs arrive as INPUT_<NAME> variables, outputs go to the file GITHUB_OUTPUT names.

import { appendFileSync, existsSync, readFileSync } from "node:fs";

type Env = NodeJS.ProcessEnv;

/** An input as the runner passes it (`with: { body-file: … }` → INPUT_BODY-FILE). */
export function input(name: string, env: Env = process.env): string {
  return (env[`INPUT_${name.replace(/ /g, "_").toUpperCase()}`] ?? "").trim();
}

/** A multiline or comma-separated input as a list, blanks dropped. */
export function listInput(name: string, env: Env = process.env): string[] {
  return input(name, env)
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function setOutput(
  name: string,
  value: string | number,
  env: Env = process.env,
): void {
  if (env.GITHUB_OUTPUT)
    appendFileSync(env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

export function appendSummary(markdown: string, env: Env = process.env): void {
  if (env.GITHUB_STEP_SUMMARY)
    appendFileSync(env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
}

export const log = {
  info: (message: string) => console.log(message),
  notice: (message: string) => console.log(`::notice::${message}`),
  warning: (message: string) => console.log(`::warning::${message}`),
};

function readEvent(env: Env): Record<string, unknown> {
  const path = env.GITHUB_EVENT_PATH;
  if (!path || !existsSync(path)) return {};
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

/**
 * The PR this run reports on: the `pr-number` input, else the pull request of a
 * `pull_request` or `pull_request_target` event, else the first PR of a `workflow_run`.
 */
export function prNumber(env: Env = process.env): number | null {
  const given = Number(input("pr-number", env));
  if (Number.isInteger(given) && given > 0) return given;
  const event = readEvent(env) as {
    pull_request?: { number?: number };
    workflow_run?: { pull_requests?: { number?: number }[] };
  };
  return (
    event.pull_request?.number ??
    event.workflow_run?.pull_requests?.[0]?.number ??
    null
  );
}

export interface Target {
  owner: string;
  repo: string;
  prNumber: number;
}

/** The repo and PR to comment on, or null when the run belongs to no PR. */
export function target(env: Env = process.env): Target | null {
  const [owner, repo] = (
    input("repository", env) ||
    env.GITHUB_REPOSITORY ||
    ""
  ).split("/");
  const number = prNumber(env);
  if (!owner || !repo || !number) return null;
  return { owner, repo, prNumber: number };
}
