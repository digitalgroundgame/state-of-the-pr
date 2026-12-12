// What a JavaScript action reads from and writes to the runner, without @actions/core:
// inputs arrive as INPUT_<NAME> variables, outputs go to the file GITHUB_OUTPUT names.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
/** An input as the runner passes it (`with: { body-file: … }` → INPUT_BODY-FILE). */
export function input(name, env = process.env) {
    return (env[`INPUT_${name.replace(/ /g, "_").toUpperCase()}`] ?? "").trim();
}
/** A multiline or comma-separated input as a list, blanks dropped. */
export function listInput(name, env = process.env) {
    return input(name, env)
        .split(/[\n,]/)
        .map((item) => item.trim())
        .filter(Boolean);
}
export function setOutput(name, value, env = process.env) {
    if (env.GITHUB_OUTPUT)
        appendFileSync(env.GITHUB_OUTPUT, `${name}=${value}\n`);
}
export function appendSummary(markdown, env = process.env) {
    if (env.GITHUB_STEP_SUMMARY)
        appendFileSync(env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
}
export const log = {
    info: (message) => console.log(message),
    notice: (message) => console.log(`::notice::${message}`),
    warning: (message) => console.log(`::warning::${message}`),
};
function readEvent(env) {
    const path = env.GITHUB_EVENT_PATH;
    if (!path || !existsSync(path))
        return {};
    return JSON.parse(readFileSync(path, "utf8"));
}
/**
 * The PR this run reports on: the `pr-number` input, else the pull request of a
 * `pull_request` or `pull_request_target` event, else the first PR of a `workflow_run`.
 */
export function prNumber(env = process.env) {
    const given = Number(input("pr-number", env));
    if (Number.isInteger(given) && given > 0)
        return given;
    const event = readEvent(env);
    return (event.pull_request?.number ??
        event.workflow_run?.pull_requests?.[0]?.number ??
        null);
}
/** The repo and PR to comment on, or null when the run belongs to no PR. */
export function target(env = process.env) {
    const [owner, repo] = (input("repository", env) ||
        env.GITHUB_REPOSITORY ||
        "").split("/");
    const number = prNumber(env);
    if (!owner || !repo || !number)
        return null;
    return { owner, repo, prNumber: number };
}
