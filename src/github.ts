// A small client for the few GitHub REST calls these actions make. The actions ship
// without node_modules, so they use Node's own fetch rather than Octokit.

export class GitHubError extends Error {
  constructor(
    readonly status: number,
    readonly method: string,
    readonly path: string,
    message: string,
  ) {
    super(`${method} ${path} answered ${status}: ${message}`);
  }
}

export interface GitHub {
  request<T>(method: string, path: string, body?: unknown): Promise<T>;
  /** Every page of a list endpoint, following the `Link: rel="next"` header. */
  paginate<T>(path: string): Promise<T[]>;
}

export function gitHub({
  token,
  apiUrl = process.env.GITHUB_API_URL || "https://api.github.com",
}: {
  token: string | undefined;
  apiUrl?: string;
}): GitHub {
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "state-of-the-pr",
  };
  if (token) headers.authorization = `Bearer ${token}`;

  async function send(
    method: string,
    url: string,
    body?: unknown,
  ): Promise<Response> {
    const response = await fetch(url, {
      method,
      headers:
        body === undefined
          ? headers
          : { ...headers, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      let message = text;
      try {
        message = (JSON.parse(text) as { message?: string }).message ?? text;
      } catch {
        // Not JSON: keep the text.
      }
      throw new GitHubError(
        response.status,
        method,
        url.replace(apiUrl, ""),
        message,
      );
    }
    return response;
  }

  return {
    async request<T>(method: string, path: string, body?: unknown): Promise<T> {
      const response = await send(method, `${apiUrl}${path}`, body);
      return (response.status === 204 ? undefined : await response.json()) as T;
    },
    async paginate<T>(path: string): Promise<T[]> {
      const items: T[] = [];
      let url: string | undefined = `${apiUrl}${path}`;
      while (url) {
        const response = await send("GET", url);
        items.push(...((await response.json()) as T[]));
        url = /<([^>]+)>;\s*rel="next"/.exec(
          response.headers.get("link") ?? "",
        )?.[1];
      }
      return items;
    },
  };
}
