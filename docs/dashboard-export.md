# Dashboard export

BranchValet writes what its agents did in each repository to one JSON file that another project, such as a dashboard, can read:

```text
~/.branch-valet/export/dashboard.json
```

The file stays on this computer and only your user can read it. BranchValet sends it nowhere. It has issue titles, repository names and activity, so think about who can see a dashboard before you publish one, above all for private repositories.

To see the present state in a terminal, use the [terminal dashboard](terminal-dashboard.md) instead.

## Update it

- **An open Issues console** updates its own repository: the work every minute, and GitHub every five minutes or after a job ends. Other repositories in the file stay as they are.
- **`branch-valet export`** rebuilds every repository that BranchValet knows, without a console. `branch-valet export owner/name` rebuilds only that one, also when it is not known yet.

The file is replaced in one step, so a reader never sees half of it. `updatedAt` says when GitHub was last read for a project. If an update fails, the console says so once, the file keeps its last content and the work of the agents goes on.

## Read it

[dashboard.schema.json](dashboard.schema.json) is the exact format and [dashboard.sample.json](dashboard.sample.json) an example with invented data.

| Field | Meaning |
|---|---|
| `schemaVersion` | `1`. New fields can appear in version 1, so ignore the ones you do not know. A field that is removed, renamed or changes its meaning needs version 2 |
| `projects[].issues` | Issues that an agent worked on. An agent label alone does not count |
| `projects[].otherPullRequests` | PRs that an agent worked on and that belong to none of those issues |
| `historyComplete` | `false` when GitHub has more than 1,000 issues or PRs, so that the oldest are missing |
| `recordedSince` | When BranchValet began to keep every run. Earlier runs are in the list only if a saved file still had them |
| `state` | See below |
| `waitingFor` | With `waiting-for-you`, what is needed in one word, such as `merge`, `privacy` or `packages`. More words can appear |
| `level` | Model level of the last start: `light`, `standard` or `deep` |
| `runs` | One entry per job with an agent: `work`, `review`, `discussion` or `fix`. The time includes checks and waiting for a free slot |

`null` means unknown, or not yet for dates. It is never a zero. Times are in UTC.

| `state` | Meaning |
|---|---|
| `working` | A job runs on the issue or its PR |
| `waiting-for-you` | It needs a decision, a push, a merge or another step of yours |
| `interrupted`, `failed` | The last work stopped or ended with an error |
| `in-review` | It has an open PR and nothing waits for you |
| `queued` | `status:ready`, so an agent can start |
| `merged` | A PR was merged, and no other is open |
| `closed` | Closed without a merged PR |
| `open` | None of these |

| `result` of a run | Meaning |
|---|---|
| `published` | The work reached a PR |
| `finished` | It ended without an error |
| `needs-decision`, `needs-you`, `usage-limit` | It stopped for a finding, for you, or at an account limit |
| `stopped`, `interrupted`, `failed` | You stopped it, something cut it short, or it ended with an error |
| `null` | Nothing says how it ended, usually because the work is old |

There are no totals: add up the entries. A PR that closes two issues appears in both, so count PRs by `number`.

## History

`~/.branch-valet/history` keeps one folder per repository and is never cleaned up:

- `runs.jsonl` has one line per finished job, with numbers, dates and fixed words. If it is deleted, only what the other files still have comes back.
- `github.json` has what GitHub said about issues and PRs, titles included. It can be read again.

The runs come from files that BranchValet saves anyway: job logs, which are kept for 14 days, the saved stages of each issue and PR, and the starts and ends of each issue. A job that ends without an open console is added when one opens or with `branch-valet export`. After more than 14 days without either, old reviews and discussions can be missing. The start of older work comes from the date of the `status:in-progress` label on GitHub.

Never exported: code, diffs, file and branch names, prompts, output, error messages, findings, comments, people and local paths. A title that looks like a key or private data becomes `null`, with `titleWithheld` set to `true`. That check uses the built-in rules, not the full scan before a push.
