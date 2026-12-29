# BranchValet architecture

[BranchValet](README.md) runs two independent Node.js terminal processes against a GitHub repository. [`branch-valet`](docs/commands.md) finds the repository of the current folder, reads its [shared settings](docs/settings.md) from GitHub and opens the Issues console. It also contains the PR list of the other one, PR Dispatcher, so it can do all the work alone. PR Dispatcher is going away and only opens from a [checkout](docs/development.md). Each resolves the repository from the target checkout with GitHub CLI. The checkout supplies repository identity. The host fetches and pushes with your token through a [private bare repository](src/git-transport.mjs) and copies commits to and from the agent checkouts in Docker volumes.

```mermaid
flowchart TD
  Issues["Issues console · branch-valet<br/>issue list and PR list"]
  PRs["PR Dispatcher · npm run prs"]
  GH["GitHub issues, labels, PRs and comments"]
  Local["Shared Claude and Codex containers"]
  Cloud["GitHub Copilot review"]
  Builder["Temporary dependency installer"]
  Tests["Offline npm test worker"]
  Blender["Offline Blender worker"]
  Human["Maintainer"]
  Duet["Claude Duet app"]

  Human -->|"chat about the work"| Duet
  Duet -->|"create issues"| GH
  Human -->|"create issues manually when needed"| GH
  Issues <-->|"gh · poll, claim and update issues"| GH
  PRs <-->|"gh · inspect PRs and assign providers"| GH
  Issues -->|"work, discussion, issue review"| Local
  PRs -->|"analysis, discussion, fixes"| Local
  Local -->|"commits, verdicts and reports"| Issues
  Local -->|"commits, verdicts and reports"| PRs
  PRs -->|"advisory review pinned to head commit, verified pushes"| GH
  PRs -->|"request review"| Cloud
  Cloud -->|"findings"| GH
  PRs --> Builder
  Builder -->|"read-only dependencies"| Tests
  Tests -->|"exit code and log tail"| PRs
  Issues -->|"serialize queued scripts"| Blender
  Human -->|"approve and merge"| GH
  Issues <-->|"state, events · requests from Duet"| Status["Status and request files"]
  PRs <-->|"state, events · requests from Duet"| Status
  Issues -->|"alerts"| Human
  PRs -->|"alerts"| Human
  Status <-.->|"limited session · off until checked"| Duet
```

The dashed line is built but [off until you check it](docs/duet-connection.md#turn-on-the-session) on your computer.

## Scheduling and coordination

The [Issues console](src/dispatcher.mjs) polls up to 100 open issues every 60 seconds by default. Your [personal settings](docs/settings.md#personal-settings) can change that. Auto Send is off until you turn it on, for each repository. Pause prevents new implementation starts and auto scheduling. Use Stop to interrupt running work. Each open Issues console [records itself](src/open-consoles.mjs) in `~/.branch-valet/consoles`, and a second one for the same repository asks before it opens. After each poll it also reads the open PRs and links each to the issues it closes or to the issue its `agent/issue-N` branch names. Their [progress](src/issue-prs.mjs) comes from the same saved records and steps as the PR console. A review or test running inside a separate PR Dispatcher shows up once it is recorded or posted.

[PR Dispatcher](src/pr-dispatcher.mjs) polls up to 100 open PRs and 200 open issues every minute. It refreshes linked issues when a PR is selected. Assigning a PR label alone never starts a job. The [console](src/pr-console.mjs) tracks active tasks, pending Copilot requests, menus and reports in memory. The [GitHub adapter](src/pr-github.mjs) handles reads, label changes, requests and publication.

The Issues console runs the same PR console inside its own process: once for all open PRs (**p**) and once for each review opened from an issue (**V**). These views share their active jobs, reports and held posts, so none starts what another one runs. A PR belongs to the issues it closes and to the issue its branch names. PR work is refused while an agent has one of those issues, and an issue is refused while one of its PRs is being worked on. The claim is made before the containers and labels are checked, so Auto Send and a key press cannot both win.

Each console process tracks its own active jobs. Each agent takes up to two development jobs and, separately, up to two reviews, counting issues and PRs together. Work that can change code is development. Reviews, tests and read-only discussions are reviews. A console checks this before it starts a job, and Auto Send fills the free slots on each poll. The consoles share containers, credentials and a [resource scheduler](README.md#shared-resource-scheduler). It applies the same limits to the jobs of both, and makes them wait for a busy checkout and for free memory. It **does not coordinate which console picks up a task**. The PR console checks linked issue `review:pending` labels and outstanding Copilot requests before starting another review. These signals do not cover every possible race. Keep one console responsible for a given task.

## Issue lifecycle

Issues start in the Claude Duet app, where Claude creates them on GitHub from your conversation, or manually on GitHub. Duet runs outside BranchValet. GitHub links them, and so does an optional [limited session](docs/duet-connection.md), off until its check passes. It reads the status and sends the console the actions that you ask for. The console runs one only if it still offers it, with the same code as its keys, and sensitive actions also need a button. If you turn on the [state labels](docs/labels.md#state-labels-for-claude-duet), the console shows each change of state on GitHub too. The Issues console can also [draft issues](docs/new-issues.md#draft-in-the-issues-console). It checks each one for private data before it creates it. Issues from Duet or GitHub have no such step: whoever creates them checks the text.

1. **Agent Routing.** Before new work starts, by Auto Send or by hand, [Claude Opus reads](src/issue-routing.mjs) each ready issue that lacks an agent or a model label, one at a time. The console settles related work, limits and free slots, and adds the labels. See [who chooses](docs/labels.md#who-chooses-the-agent-and-the-level).
2. **Claim.** Auto Send selects `status:ready` issues with exactly one configured local agent label. Manual **w** prompts for a provider only when an unassigned ready issue got no choice. The launcher rechecks GitHub, claims `status:in-progress` and clears previous review markers.
3. **Implement.** The agent commits on `agent/issue-N`. After privacy and security checks and isolated tests, the host pushes the branch, opens or updates the PR and moves the issue to `status:in-review`. Work and interactive issue discussion share a persistent workspace and conversation. Discussion can make requested changes. Before resuming, the checkout catches up with the pushed branch. If both have new commits, the runner pauses with a `diverged` request, and [your choice](README.md#when-versions-diverge) is applied on resume. If the base branch moved while the work waited for a decision or for its tests, the runner [merges it and inspects everything again](README.md#when-the-base-branch-moves).
4. **Review.** Auto Send, or **v** on an issue in review, looks up an open PR by that branch name and schedules the other provider in a separate issue review workspace. It sets `review:pending`. The reviewer gets the PR checkout and its comments, has no GitHub access and ends with a verdict block. The host checks it for [private data](README.md#privacy-check) and posts it as an advisory review pinned to the reviewed commit, in the format PR Dispatcher reads, and returns the issue to `status:ready` when changes are requested. A posted review replaces the pending marker with `review:complete`. A review with private data keeps the pending marker and waits for your decision with **U**. Failed or stopped reviews clear the pending marker. Inspect **e** to see the actual outcome.
5. **Know how it ended.** When the agent process ends, the console saves the result next to the workflow record, so it survives a restart. An opened PR moves the issue to review on screen at once, without waiting for the next poll. An error before the workflow starts, such as a missing sign-in or no Docker, is held with its cause like any other failure. Work counts as interrupted only when you stop it, its container stops or restarts, or the console closes.
6. **Resume.** Requeued work can reuse the implementation session. Resuming interrupted `status:in-progress` work requires the original provider and a saved work session. On its first scheduling pass, Auto Send also looks for recoverable work and clears stale pending markers on in-review issues. It also resumes work that a [usage limit](README.md#after-a-usage-limit) stopped, once, after the limit resets.
7. **Clean up.** The Issues console checks for a merged PR on the issue branch. It skips ready or in-progress issues and branches with an open PR. Eligible cleanup removes issue work and review sessions from available providers and clears review markers. An issue GitHub has closed gets `status:done`. PR checkouts of merged and closed PRs are removed too, by either console, unless they are in use or hold work that was never pushed. Offline providers wait until available. Closing an issue alone does not trigger cleanup.

The [label guide](docs/labels.md) covers issue and PR routing. Repositories can implement external Copilot coding-agent workflows for `agent:copilot`. BranchValet leaves that issue route to GitHub. The PR console’s Copilot review request is a separate operation.

## PR lifecycle

| Action | Inputs and execution | Result |
| --- | --- | --- |
| **v** Review | A fresh local CLI analyzes the title, description, diff, recent comments and saved discussion notes. It gets no checkout to edit, but can open the PR head in a sandboxed live browser. | The host validates a leading decision and nonempty report, rechecks head, base and assignment, then posts an advisory review comment. Copilot requests follow GitHub’s own review flow. |
| **t** Test | The host fetches base manifests and the PR archive. A networked installer prepares dependencies for a separate offline test worker. The selected provider interprets the output. | A local test report can be published as a comment with **e**, select report, **P**, **y**. The log attachment stays local. |
| **D** Discuss | The host stages a fresh temporary snapshot of the PR, diff, reviews, conversation, inline comments and local report text. It hands the terminal to the chosen provider. | A read-only discussion returns to the console on exit. The snapshot is removed. The conversation does not update GitHub or the implementation session. |
| **D → e** Edit | The chosen provider works in its persistent PR checkout without GitHub access. | Commits open in Review update. When the agent marks them ready, the pipeline runs privacy and security checks, tests, then the host pushes and comments. |
| **R** Send back | The chosen provider uses a dedicated persistent PR checkout in the sandbox. It checks the same-repository branch against the selected commit and supplies the GitHub feedback. With Auto Send on, the label [`test:changes-needed`](docs/labels.md#test-result-labels) or [`review:changes-requested`](docs/labels.md#requesting-changes) starts it for the author of the PR. | After the checks pass, the host pushes fixes to the existing branch and posts a summary. No automatic re-review or merge follows. |

The [PR model](src/pr-model.mjs) combines author labels, linked issue routes and recognized Copilot authors. Reviewers and testers must differ from the identified author. A send-back override does not change routing labels. If someone else implemented fixes, check the next reviewer manually.

[Local analysis](src/pr-workers.mjs) receives no GitHub token. The host posts its report with your GitHub token. Reviews are advisory comments that include the reviewed commit SHA. A failed publication leaves the report available for manual retry while that console and revision remain active. The maintainer checks CI and merges on GitHub.

## State and lifetime

| State | Location and lifetime |
| --- | --- |
| Routing, commits, PR comments and decisions | GitHub, shared across consoles |
| Shared settings of a repository | `.branch-valet/config.json` on its default branch, with a copy in `~/.branch-valet/repositories` |
| Personal settings | `~/.branch-valet/config.json` |
| Auto Send preference | `~/.branch-valet/repositories`, for each repository. It also remembers that you accepted to use BranchValet there |
| Issue sessions and checkouts | Named Docker volumes, retained across container stops and destroyed when the container [changes repository](docs/container-reset.md) |
| Provider login | `branch-valet-codex-auth` for Codex. For Claude, its home volume, and a copy in `branch-valet-claude-auth` since the first change of repository |
| Repository that each agent container works for | `~/.branch-valet/agent-repos` |
| PR follow-up work | Separate repository key ending in `-pr`, keyed by PR number and provider. Removed after the PR is merged or closed, unless it holds unpublished work. |
| Issue drafts and decisions | `~/.branch-valet/drafts` |
| Work, approval and verification records, discussion notes | `~/.branch-valet/verification`, separate for issues and PRs |
| Key for the hashes of accepted private data | `~/.branch-valet/privacy.key`, owner-only. Without it, accepted values ask again |
| Personal data a project allows | `.branch-valet/privacy.json` in the base branch of the target repository |
| Running and waiting jobs | `~/.branch-valet/resources`, shared by both consoles |
| Status, events and requests from Duet | `~/.branch-valet/bridge`, shared by both consoles. It also holds the alert settings, the state labels already sent and the sign-in of the Duet session, which `branch-valet duet clean` deletes |
| Private copy of the repository for fetches and pushes | `~/.branch-valet/git`. It also keeps unpublished commits, so do not delete it while work is unfinished |
| Offline advisory database | `~/.branch-valet/osv`, or the folder in `DISPATCH_OSV_DIR` |
| PR reports | Process memory keyed by PR number, head and base commits |
| PR events | `~/.branch-valet/pr-logs/<repository-hash>/<PR>.json`, latest 100 events |
| Job output | `~/.branch-valet/job-logs`, owner-only, up to 1 MB per job, 10 jobs per item and 14 days. The viewer shows the latest 64 KiB |
| Stats selections, busy flags and Blender queue | Memory of the responsible console |

[Resource stats](src/resource-stats.mjs) sample host and Docker usage. Both consoles show the same shared agent totals when enabled. [Blender](docs/blender.md) requires the Issues console’s relay. The PR console can display worker usage independently.

See [security architecture](docs/security-architecture.md) for credential and network boundaries, [sandbox setup](tools/agent-sandbox/README.md) for provider lifecycle and the [PR guide](docs/pr-dispatcher.md) for operator controls.
