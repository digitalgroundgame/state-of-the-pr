// The root action: posts the markdown it's given as one section of the PR's shared
// comment.

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { input, listInput, log, setOutput, target } from "./action.ts";
import {
  assertSectionName,
  DEFAULT_MARKER,
  postSection,
  type Layout,
} from "./comment.ts";
import { gitHub } from "./github.ts";

export function layout(
  env: NodeJS.ProcessEnv = process.env,
): Layout & { replaces: string[] } {
  return {
    marker: input("marker", env) || DEFAULT_MARKER,
    order: listInput("order", env),
    remove: listInput("remove-sections", env),
    // Markers can hold commas, so only newlines separate them.
    replaces: input("replaces", env)
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
  };
}

/**
 * Posts `content` as section `name`, or says why it didn't. A failure to post fails the
 * step only when `fail-on-error` is true: a report is informational.
 */
export async function post(
  name: string,
  content: string,
  env: NodeJS.ProcessEnv = process.env,
  options?: Parameters<typeof postSection>[5],
): Promise<void> {
  const where = target(env);
  if (!where) {
    log.notice(
      `No pull request for this run, so the ${name} section wasn't posted.`,
    );
    return;
  }
  const token = input("token", env);
  if (!token) {
    log.warning(`No token, so the ${name} section wasn't posted.`);
    return;
  }
  try {
    const posted = await postSection(
      gitHub({ token }),
      where,
      name,
      content,
      layout(env),
      options,
    );
    setOutput("comment-id", posted.id, env);
    setOutput("comment-url", posted.url, env);
    log.info(`Posted the ${name} section: ${posted.url}`);
  } catch (err) {
    const message = `Could not post the ${name} section: ${(err as Error).message}`;
    if (input("fail-on-error", env) === "true") throw new Error(message);
    log.warning(message);
  }
}

export async function main(
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const name = input("section", env);
  if (!name) throw new Error("The section input is required.");
  assertSectionName(name);
  const file = input("body-file", env);
  let body = input("body", env);
  if (file) {
    if (!existsSync(file)) {
      log.warning(
        `${file} doesn't exist, so the ${name} section wasn't posted.`,
      );
      return;
    }
    body = readFileSync(file, "utf8");
  }
  if (!body.trim()) {
    log.notice(`The ${name} section is empty, so it wasn't posted.`);
    return;
  }
  await post(name, body, env);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err: Error) => {
    console.log(`::error::${err.message}`);
    process.exitCode = 1;
  });
}
