# Dashboard cards

`dashboard.mjs` renders `assets/dashboard-{light,dark}.svg` from GitHub's GraphQL
API. No npm dependencies: Node 22 and a token are enough.

```sh
GITHUB_TOKEN=$(gh auth token) node scripts/dashboard.mjs
```

`.github/workflows/dashboard.yml` runs it every Monday and on demand, then
commits whatever changed. Run the workflow manually after editing the script.

## What the numbers mean

Public activity only, so a default `GITHUB_TOKEN` is enough and nothing from
private repositories can end up in the card. Set `DASHBOARD_TOKEN` if you want
to render with a different token.

| Field | Source |
| --- | --- |
| Starred Repos | `starredRepositories.totalCount` |
| Stars Earned | sum of `stargazerCount` over owned, non-fork repositories |
| Contributed to | distinct public repositories from authored PRs, authored issues and reviews |
| Pull Requests | `totalPullRequestContributions` summed per year |
| PR Code Changes | `additions` / `deletions` over public PRs authored, all years |
| Issues | `totalIssueContributions` summed per year |
| Code Reviews | `totalPullRequestReviewContributions` summed per year |
| Chart | same contribution collection, bucketed per month |
| Language bar | `languages` sizes across owned, non-fork repositories |

`contributionsCollection` reports private work as a single restricted count, so
private activity is excluded rather than guessed at. The chart has no
`review_comments` or `issue_comments` series because the API exposes neither.