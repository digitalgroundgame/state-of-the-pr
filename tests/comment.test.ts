import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_MARKER,
  postSection,
  readSections,
  withSection,
} from "../src/comment.ts";
import { gitHub } from "../src/github.ts";
import { fakeGitHub } from "./fake-github.ts";

const github = gitHub({ token: "t0ken" });
const target = { owner: "owner", repo: "repo", prNumber: 42 };
const layout = {
  marker: DEFAULT_MARKER,
  order: ["coverage", "bundle-size", "lighthouse"],
  remove: [],
};
const replacing = (...replaces: string[]) => ({ ...layout, replaces });
const set = (body: string | undefined, name: string, content: string) =>
  withSection(body, name, content, layout);
const noWait = async () => undefined;

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("withSection", () => {
  it("keeps the other sections, in the given order whoever wrote last", () => {
    let body = set(undefined, "lighthouse", "LH");
    body = set(body, "coverage", "COV");
    body = set(body, "bundle-size", "BS");
    body = set(body, "lighthouse", "LH 2");
    expect(body).toBe(
      [
        DEFAULT_MARKER,
        "<!-- section:coverage -->\nCOV\n<!-- /section:coverage -->",
        "<!-- section:bundle-size -->\nBS\n<!-- /section:bundle-size -->",
        "<!-- section:lighthouse -->\nLH 2\n<!-- /section:lighthouse -->",
      ].join("\n\n"),
    );
  });

  it("puts sections the order doesn't name after the ones it does, as the comment has them", () => {
    let body = set(undefined, "screenshots", "SS");
    body = set(body, "e2e", "E2E");
    body = set(body, "coverage", "COV");
    expect([...readSections(body).keys()]).toEqual([
      "coverage",
      "screenshots",
      "e2e",
    ]);
  });

  it("keeps the order a comment has when none is given", () => {
    const loose = { ...layout, order: [] };
    let body = withSection(undefined, "b", "B", loose);
    body = withSection(body, "a", "A", loose);
    body = withSection(body, "b", "B 2", loose);
    expect([...readSections(body)]).toEqual([
      ["b", "B 2"],
      ["a", "A"],
    ]);
  });

  it("drops the sections it's told to remove", () => {
    const body = withSection(
      set(undefined, "retired", "old"),
      "coverage",
      "COV",
      {
        ...layout,
        remove: ["retired"],
      },
    );
    expect(body).not.toContain("retired");
  });

  it("drops what an older comment had outside any section", () => {
    const body = set(
      `${DEFAULT_MARKER}\n<h2>Coverage Report</h2>`,
      "coverage",
      "new",
    );
    expect(readSections(body)).toEqual(new Map([["coverage", "new"]]));
    expect(body).not.toContain("Coverage Report");
  });

  it("reads a section back from a body GitHub returned with CRLFs", () => {
    const body = set(undefined, "coverage", "a\nb").replaceAll("\n", "\r\n");
    expect(readSections(body).get("coverage")).toBe("a\nb");
  });

  it("opens with the marker it's given", () => {
    const body = withSection(undefined, "coverage", "x", {
      ...layout,
      marker: "<!-- mine -->",
    });
    expect(body.startsWith("<!-- mine -->\n")).toBe(true);
  });
});

describe("postSection", () => {
  it("creates the comment when the PR has none, and says where it is", async () => {
    const comments = fakeGitHub([
      { id: 1, body: "a person's comment", person: true },
    ]);

    const posted = await postSection(
      github,
      target,
      "bundle-size",
      "BS",
      layout,
      {
        sleep: noWait,
      },
    );

    expect(comments.get(1)).toBe("a person's comment");
    expect(readSections(comments.get(2))).toEqual(
      new Map([["bundle-size", "BS"]]),
    );
    expect(posted).toEqual({
      id: 2,
      url: "https://github.com/owner/repo/pull/42#issuecomment-2",
    });
    expect(vi.mocked(fetch).mock.calls[0]![1]?.headers).toMatchObject({
      authorization: "Bearer t0ken",
    });
  });

  it("replaces only its own section of an existing comment", async () => {
    const comments = fakeGitHub([
      {
        id: 5,
        body: set(set(undefined, "coverage", "COV"), "lighthouse", "old"),
      },
    ]);

    await postSection(github, target, "lighthouse", "new", layout, {
      sleep: noWait,
    });

    expect([...comments.keys()]).toEqual([5]);
    expect(readSections(comments.get(5))).toEqual(
      new Map([
        ["coverage", "COV"],
        ["lighthouse", "new"],
      ]),
    );
  });

  it("leaves alone a comment with another marker", async () => {
    const comments = fakeGitHub([
      {
        id: 5,
        body: withSection(undefined, "coverage", "COV", {
          ...layout,
          marker: "<!-- x -->",
        }),
      },
    ]);

    await postSection(github, target, "coverage", "new", layout, {
      sleep: noWait,
    });

    expect(readSections(comments.get(5)).get("coverage")).toBe("COV");
    expect(readSections(comments.get(6)).get("coverage")).toBe("new");
  });

  it("finds the comment past the first page of a long thread", async () => {
    const people = Array.from({ length: 120 }, (_, i) => ({
      id: i + 1,
      body: `comment ${i}`,
      person: true,
    }));
    const comments = fakeGitHub([
      ...people,
      { id: 500, body: set(undefined, "lighthouse", "x") },
    ]);

    await postSection(github, target, "coverage", "COV", layout, {
      sleep: noWait,
    });

    expect(comments.size).toBe(121);
    expect(readSections(comments.get(500)).get("coverage")).toBe("COV");
  });

  it("deletes the older, separate comment it replaces", async () => {
    const comments = fakeGitHub([
      { id: 1, body: "<!-- bundle-size -->\n## Bundle size" },
      { id: 2, body: "<!-- lighthouse -->\n## Lighthouse" },
    ]);

    await postSection(
      github,
      target,
      "bundle-size",
      "BS",
      replacing("<!-- bundle-size -->"),
      {
        sleep: noWait,
      },
    );

    expect([...comments.keys()]).toEqual([2, 3]);
  });

  it("leaves alone a person's comment that quotes a marker", async () => {
    const review = `Checked that \`<!-- bundle-size -->\` and \`${DEFAULT_MARKER}\` aren't read elsewhere.`;
    const comments = fakeGitHub([{ id: 1, body: review, person: true }]);

    await postSection(
      github,
      target,
      "bundle-size",
      "BS",
      replacing("<!-- bundle-size -->"),
      {
        sleep: noWait,
      },
    );

    expect(comments.get(1)).toBe(review);
    expect(readSections(comments.get(2))).toEqual(
      new Map([["bundle-size", "BS"]]),
    );
  });

  it("writes its section again when another job's write dropped it", async () => {
    const comments = fakeGitHub([
      { id: 1, body: set(undefined, "coverage", "COV") },
    ]);
    // Another job read the comment before this one wrote, and writes it back after.
    const before = comments.get(1)!;
    let raced = false;
    const sleep = async () => {
      if (raced) return;
      raced = true;
      comments.set(1, set(before, "lighthouse", "LH"));
    };

    await postSection(github, target, "bundle-size", "BS", layout, { sleep });

    expect(readSections(comments.get(1))).toEqual(
      new Map([
        ["coverage", "COV"],
        ["bundle-size", "BS"],
        ["lighthouse", "LH"],
      ]),
    );
  });

  it("moves its section to the older comment when two jobs created one at once", async () => {
    const comments = fakeGitHub();
    let raced = false;
    const sleep = async () => {
      if (raced) return;
      raced = true;
      // Another job posted its own comment just before this one did.
      comments.set(0, set(undefined, "coverage", "COV"));
    };

    await postSection(github, target, "lighthouse", "LH", layout, { sleep });

    expect([...comments.keys()]).toEqual([0]);
    expect(readSections(comments.get(0))).toEqual(
      new Map([
        ["coverage", "COV"],
        ["lighthouse", "LH"],
      ]),
    );
  });

  it("gives up, saying so, when its section keeps being overwritten", async () => {
    const comments = fakeGitHub([
      { id: 1, body: set(undefined, "coverage", "COV") },
    ]);
    const sleep = async () => {
      comments.set(1, set(undefined, "coverage", "COV"));
    };

    await expect(
      postSection(github, target, "lighthouse", "LH", layout, { sleep }),
    ).rejects.toThrow("another job kept overwriting the lighthouse section");
  });

  it("refuses a section name that can't sit in a marker", async () => {
    await expect(
      postSection(github, target, "a b", "x", layout),
    ).rejects.toThrow('not "a b"');
    expect(fetch).not.toHaveBeenCalled();
  });

  it("throws with GitHub's answer when listing or writing fails", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ message: "Bad credentials" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
    );
    await expect(
      postSection(github, target, "coverage", "x", layout, { sleep: noWait }),
    ).rejects.toMatchObject({
      status: 401,
      message: expect.stringContaining("Bad credentials"),
    });
  });
});
