# state-of-the-pr

GitHub Actions that keep **one PR comment** for all of a repo's CI reports. Each report
owns a named section of that comment and replaces only its own section, so a new push
edits the comment rather than adding another, and a job that didn't run leaves its last
section in place.

Two actions live here:

| Action                                       | What it posts                                                                       |
| -------------------------------------------- | ----------------------------------------------------------------------------------- |
| `digitalgroundgame/state-of-the-pr`          | Any markdown you give it, as one section                                            |
| `digitalgroundgame/state-of-the-pr/coverage` | A Vitest coverage report: project total, touched files, and the PR's patch coverage |

They run on Node 24 with no dependencies, so a step adds a second or two to the job it's in.

## Post a section

```yaml
permissions:
  pull-requests: write

steps:
  # …a step that writes bundle-size.md
  - uses: digitalgroundgame/state-of-the-pr@v1
    with:
      section: bundle-size
      body-file: bundle-size.md
      order: coverage, bundle-size, lighthouse
```

Every job that writes to the same comment must use the same `marker` (the default is
fine). `order` lists sections top to bottom; sections it doesn't name follow in the order
the comment already has them.

## Post a coverage report

Have Vitest write the `json` and `json-summary` reports:

```ts
// vitest.config.ts
export default defineConfig({
  test: {
    coverage: { provider: "v8", reporter: ["text", "json", "json-summary"] },
  },
});
```

```yaml
- run: pnpm vitest run --coverage
- uses: digitalgroundgame/state-of-the-pr/coverage@v1
  with:
    # The base branch's coverage-summary.json, if you keep one, adds a change column.
    base-coverage-summary: ${{ steps.base.outputs.path }}
```

The report also goes to the job summary. It never fails the build unless `fail-on-error`
is `true`.

## Inputs

Both actions take these:

| Input             | Default                    | Meaning                                                                 |
| ----------------- | -------------------------- | ----------------------------------------------------------------------- |
| `marker`          | `<!-- state-of-the-pr -->` | Opens the shared comment and finds it again                             |
| `order`           |                            | Section names, top to bottom, comma- or newline-separated               |
| `remove-sections` |                            | Sections to drop, such as a report the repo no longer runs              |
| `replaces`        |                            | Markers of older, separate comments to delete, one per line             |
| `pr-number`       | the event's PR             | The PR to comment on (`pull_request` and `workflow_run` events find it) |
| `token`           | `${{ github.token }}`      | Pass a GitHub App token to post as that App; keep one identity per repo |
| `fail-on-error`   | `false`                    | Fail the step when the comment can't be written                         |

The root action also takes `section` (required), `body` and `body-file`. The coverage
action takes `coverage-summary`, `coverage-final`, `base-coverage-summary`, `root`, `sha`
and `section` (default `coverage`).

Both set `comment-id` and `comment-url` outputs.

## How it avoids losing a section

GitHub has no conditional write for comments, so two jobs that read the comment at once
could each write it back without the other's section. After writing, a job waits a few
seconds, reads the comment again and writes its section again if it's missing. Two jobs
that each create the comment keep the older one. Only comments a bot wrote that start with
the marker are edited or deleted, so a person quoting the marker is left alone.

On a PR from a fork, `github.token` can't write comments, and the step warns and moves on.

## Versions

Releases are tagged `v1.2.3`, and `v1` moves to the newest `v1.x`. Pin `@v1`, or a commit
SHA if you want Dependabot to propose each update.

## Developing

```sh
pnpm install
pnpm test          # or pnpm test:coverage
pnpm check-types
pnpm build         # rebuilds dist/, which the actions run: commit it with src/
```

CI fails when `dist/` doesn't match `src/`, and on a PR it runs both actions against
that PR.
