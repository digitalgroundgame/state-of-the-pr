import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { input, listInput, prNumber, target } from "../src/action.ts";
import { readSections } from "../src/comment.ts";
import { layout, main, post } from "../src/section.ts";
import { fakeGitHub } from "./fake-github.ts";

let dir: string;
let env: NodeJS.ProcessEnv;
const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
const noWait = async () => undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "section-action-"));
  writeFileSync(
    join(dir, "event.json"),
    JSON.stringify({ pull_request: { number: 42 } }),
  );
  writeFileSync(join(dir, "output"), "");
  vi.stubGlobal("fetch", vi.fn());
  log.mockClear();
  env = {
    GITHUB_REPOSITORY: "owner/repo",
    GITHUB_EVENT_PATH: join(dir, "event.json"),
    GITHUB_OUTPUT: join(dir, "output"),
    INPUT_SECTION: "coverage",
    INPUT_TOKEN: "tok",
  };
});

afterEach(() => {
  rmSync(dir, { recursive: true });
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("inputs", () => {
  it("reads an input the way the runner names it", () => {
    expect(input("body-file", { "INPUT_BODY-FILE": " a.md \n" })).toBe("a.md");
    expect(input("missing", {})).toBe("");
  });

  it("splits a list on commas and newlines", () => {
    expect(
      listInput("order", {
        INPUT_ORDER: "coverage, bundle-size\nlighthouse\n",
      }),
    ).toEqual(["coverage", "bundle-size", "lighthouse"]);
  });

  it("splits replaces on newlines only, since a marker can hold a comma", () => {
    expect(
      layout({ INPUT_REPLACES: "<!-- a, b -->\n<!-- c -->" }).replaces,
    ).toEqual(["<!-- a, b -->", "<!-- c -->"]);
  });

  it("uses the default marker unless given one", () => {
    expect(layout({}).marker).toBe("<!-- state-of-the-pr -->");
    expect(layout({ INPUT_MARKER: "<!-- coverage-report -->" }).marker).toBe(
      "<!-- coverage-report -->",
    );
  });
});

describe("the PR a run reports on", () => {
  it("is the pr-number input when given", () => {
    expect(prNumber({ ...env, "INPUT_PR-NUMBER": "7" })).toBe(7);
  });

  it("is the pull_request event's PR", () => {
    expect(target(env)).toEqual({ owner: "owner", repo: "repo", prNumber: 42 });
  });

  it("is a workflow_run's first PR", () => {
    writeFileSync(
      join(dir, "event.json"),
      JSON.stringify({ workflow_run: { pull_requests: [{ number: 9 }] } }),
    );
    expect(prNumber(env)).toBe(9);
  });

  it("is none on a push", () => {
    writeFileSync(
      join(dir, "event.json"),
      JSON.stringify({ ref: "refs/heads/main" }),
    );
    expect(target(env)).toBeNull();
    expect(prNumber({ ...env, "INPUT_PR-NUMBER": "abc" })).toBeNull();
  });
});

describe("post", () => {
  it("posts the section and sets the comment outputs", async () => {
    const comments = fakeGitHub();

    await post("coverage", "COV", env, { sleep: noWait });

    expect(readSections(comments.get(1))).toEqual(
      new Map([["coverage", "COV"]]),
    );
    expect(readFileSync(join(dir, "output"), "utf8")).toBe(
      "comment-id=1\ncomment-url=https://github.com/owner/repo/pull/42#issuecomment-1\n",
    );
  });

  it("only warns when posting fails, unless told to fail", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response('{"message":"nope"}', { status: 403 }),
    );

    await post("coverage", "COV", env, { sleep: noWait });
    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(/^::warning::Could not post.*nope/),
    );

    await expect(
      post(
        "coverage",
        "COV",
        { ...env, "INPUT_FAIL-ON-ERROR": "true" },
        { sleep: noWait },
      ),
    ).rejects.toThrow("Could not post the coverage section");
  });

  it("skips quietly outside a PR, and warns without a token", async () => {
    await post("coverage", "COV", { ...env, GITHUB_EVENT_PATH: undefined });
    await post("coverage", "COV", { ...env, INPUT_TOKEN: "" });
    expect(fetch).not.toHaveBeenCalled();
    expect(log.mock.calls.map(([line]) => line)).toEqual([
      "::notice::No pull request for this run, so the coverage section wasn't posted.",
      "::warning::No token, so the coverage section wasn't posted.",
    ]);
  });
});

describe("the section action", () => {
  it("posts the markdown of body-file", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const comments = fakeGitHub();
    writeFileSync(join(dir, "report.md"), "## Report\n");

    const run = main({
      ...env,
      "INPUT_BODY-FILE": join(dir, "report.md"),
      INPUT_BODY: "ignored",
    });
    await vi.runAllTimersAsync();
    await run;

    expect(readSections(comments.get(1)).get("coverage")).toBe("## Report");
  });

  it("posts nothing for a missing file or an empty body", async () => {
    await main({ ...env, "INPUT_BODY-FILE": join(dir, "missing.md") });
    await main({ ...env, INPUT_BODY: "  " });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("fails without a usable section name", async () => {
    await expect(main({ ...env, INPUT_SECTION: "" })).rejects.toThrow(
      "section input is required",
    );
    await expect(
      main({ ...env, INPUT_SECTION: "two words", INPUT_BODY: "x" }),
    ).rejects.toThrow("letters, digits");
  });
});
