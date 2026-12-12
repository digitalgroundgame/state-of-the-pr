import { vi } from "vitest";

const API = "https://api.github.com/repos/owner/repo";

/**
 * PR 42's comments, served through a mocked `fetch` the way GitHub's REST API does.
 * CI's token writes as a bot; a comment marked `person` was written by someone. Call
 * `vi.stubGlobal("fetch", vi.fn())` first.
 */
export function fakeGitHub(
  initial: { id: number; body: string; person?: boolean }[] = [],
) {
  const comments = new Map(
    initial.map((comment) => [comment.id, comment.body]),
  );
  const people = new Set(
    initial.filter((comment) => comment.person).map(({ id }) => id),
  );
  let nextId = Math.max(0, ...comments.keys()) + 1;
  const json = (
    body: unknown,
    status = 200,
    headers: Record<string, string> = {},
  ) =>
    status === 204
      ? new Response(null, { status })
      : new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json", ...headers },
        });
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const list = /\/issues\/42\/comments\?per_page=100(?:&page=(\d+))?$/.exec(
      url,
    );
    if (list && method === "GET") {
      const page = Number(list[1] ?? 1);
      const all = [...comments].map(([id, body]) => ({
        id,
        body,
        user: { type: people.has(id) ? "User" : "Bot" },
      }));
      const next = page * 100 < all.length && {
        link: `<${API}/issues/42/comments?per_page=100&page=${page + 1}>; rel="next"`,
      };
      return json(all.slice((page - 1) * 100, page * 100), 200, next || {});
    }
    if (url === `${API}/issues/42/comments` && method === "POST") {
      const id = nextId++;
      comments.set(id, JSON.parse(init!.body as string).body);
      return json({ id }, 201);
    }
    const one = /\/issues\/comments\/(\d+)$/.exec(url);
    if (one && comments.has(Number(one[1]))) {
      if (method === "PATCH") {
        comments.set(Number(one[1]), JSON.parse(init!.body as string).body);
        return json({ id: Number(one[1]) });
      }
      if (method === "DELETE") {
        comments.delete(Number(one[1]));
        return json(null, 204);
      }
    }
    return json({ message: "Not Found" }, 404);
  });
  return comments;
}
