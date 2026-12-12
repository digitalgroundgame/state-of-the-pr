# AGENTS.md

GitHub Actions that keep one PR comment of CI reports (see README.md). Used by
digitalgroundgame/pragmatic-papers and digitalgroundgame/dgg-companion-app.

- Package manager is pnpm. Before pushing, run `pnpm format:check && pnpm check-types && pnpm test && pnpm build`.
- The actions run `dist/` as committed. Rebuild it with `pnpm build` and commit it with every `src/` change; CI fails otherwise.
- No runtime dependencies: the actions ship without node_modules. Use Node's built-ins and `src/github.ts` for REST calls.
- REST only, no GraphQL.
- Every change lands with tests in `tests/`.
- An input change is a change to `action.yml` or `coverage/action.yml`, the README's tables, and, if it breaks callers, the major version.
- Releases: tag `vX.Y.Z` on main and move the `vX` tag to it.
