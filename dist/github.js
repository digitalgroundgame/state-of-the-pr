// A small client for the few GitHub REST calls these actions make. The actions ship
// without node_modules, so they use Node's own fetch rather than Octokit.
export class GitHubError extends Error {
    status;
    method;
    path;
    constructor(status, method, path, message) {
        super(`${method} ${path} answered ${status}: ${message}`);
        this.status = status;
        this.method = method;
        this.path = path;
    }
}
export function gitHub({ token, apiUrl = process.env.GITHUB_API_URL || "https://api.github.com", }) {
    const headers = {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "state-of-the-pr",
    };
    if (token)
        headers.authorization = `Bearer ${token}`;
    async function send(method, url, body) {
        const response = await fetch(url, {
            method,
            headers: body === undefined
                ? headers
                : { ...headers, "content-type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        if (!response.ok) {
            const text = await response.text().catch(() => "");
            let message = text;
            try {
                message = JSON.parse(text).message ?? text;
            }
            catch {
                // Not JSON: keep the text.
            }
            throw new GitHubError(response.status, method, url.replace(apiUrl, ""), message);
        }
        return response;
    }
    return {
        async request(method, path, body) {
            const response = await send(method, `${apiUrl}${path}`, body);
            return (response.status === 204 ? undefined : await response.json());
        },
        async paginate(path) {
            const items = [];
            let url = `${apiUrl}${path}`;
            while (url) {
                const response = await send("GET", url);
                items.push(...(await response.json()));
                url = /<([^>]+)>;\s*rel="next"/.exec(response.headers.get("link") ?? "")?.[1];
            }
            return items;
        },
    };
}
