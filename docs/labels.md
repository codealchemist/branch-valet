# BranchValet labels and routing

The [Issues console](../README.md) creates missing standard issue labels at startup. Press **l** for the manual subset, or [set them from Claude Duet](duet-connection.md#act-from-duet). [PR Dispatcher](pr-dispatcher.md) creates PR assignment labels as needed. Creating labels requires repository label write permission. Workflow labels are intentionally excluded from the picker so assigning them cannot claim, complete, or advance an issue by hand.

## Manually assignable in the dispatcher

| Label | Purpose | Effect |
| --- | --- | --- |
| `agent:claude` | Route to local Claude. | With Auto Send on, selects Claude when paired with `status:ready`. |
| `agent:codex` | Route to local Codex. | With Auto Send on, selects Codex when paired with `status:ready`. |
| `agent:copilot` | Route to GitHub Copilot Coding Agent. | External route. The repository needs its own automation or manual assignment. |
| `status:ready` | Human marks the issue ready for an agent. | Makes a new issue eligible for manual or automatic implementation. |
| `model:light` | Small or mechanical work. | Agents use the lighter model. See [model levels](#model-levels). |
| `model:standard` | Normal work. | Agents use their usual model. The same as no model label once work starts. |
| `model:deep` | Hard or risky work. | Agents use their strongest settings. |
| `priority:critical` | Highest priority. | Metadata only; the dispatcher does not sort by priority. |
| `priority:high` | Higher than normal priority. | Metadata only; the dispatcher does not sort by priority. |
| `priority:medium` | Normal priority. | Metadata only; the dispatcher does not sort by priority. |
| `priority:low` | Lower priority. | Metadata only; the dispatcher does not sort by priority. |

Exactly one `agent:` label may be used on a locally dispatched issue. Auto Send skips issues with no configured route or multiple `agent:` labels. The legacy labels `claude`, `codex`, and `copilot` are not routing labels.

### Model levels

Every agent turn names its model and effort, so an update of Claude Code or Codex does not change them. The values are under `models` in the [launcher configuration](../tools/agent-sandbox/dispatcher.config.json):

| Level | Claude | Codex |
| --- | --- | --- |
| Light | Sonnet 5.6, medium effort | GPT-6.2 Sol, medium effort |
| Standard | Opus 5.6, medium effort | GPT-6.3 Astra, low effort |
| Deep | Opus 5.6, high effort | GPT-6.3 Astra, high effort |

The level of an issue applies to its implementation, discussions, reviews and send-backs. If an issue has several model labels, the highest one counts. Conflict fixes, edits of a PR in a discussion, drafts, test analysis and second opinions always use the standard level. Your account must offer the models that you set there.

### Who chooses the agent and the level

With Auto Send on, a ready issue that lacks an agent label or a model label is first read by Claude Opus. It can only read: the issue and a copy of the default branch. It answers with an agent, a level and one sentence of why. Your own labels always stay, and it only fills in what is missing. To skip it, set both labels.

The console then decides the rest without a model, in this order:

1. An issue that depends on another one, or that changes the same files, goes to the same agent.
2. If the agent has reached its usage limit, the other one takes the issue.
3. If both agents fit, the one with more free development slots takes it, then the one with fewer waiting issues.

The choice becomes labels. The details and the flow of the issue show the reason. With Auto Send off, press **i** on a ready issue. **w** starts an issue at once, without an analysis.

Issues are read one at a time, for at most 5 minutes and 0.50 USD of use each, at API prices. If that fails twice, or Claude has reached its usage limit, an issue with an agent label starts at the standard level. One without an agent label waits: for you after two failures, or for the limit to reset.

**A level that Opus chose goes up by one** when you resume work that failed its checks three times, or when a second review asks for changes. A level that you set never changes.

To see whether the choices are good, run `npm run routing -- <project-folder>`. It lists each issue with its choice, how the work and the reviews ended, and what the analyses used. The records stay on your computer, in `~/.branch-valet/routing`. To turn the analysis off, set `analyzer.enabled` to `false` in the launcher configuration.

## Workflow labels managed outside the picker

| Label | Owner | When it is applied |
| --- | --- | --- |
| `status:in-progress` | Agent-start automation. | The local dispatcher claims a ready issue immediately before starting its configured agent. A cloud runner should apply it when that agent starts. The manual picker cannot assign it. |
| `status:in-review` | Issues console. | The host applies it after the checks pass, the branch is pushed and the pull request is opened or updated. Pushing fixes from the review view (**V**) or the PR list (**p**) also returns a requeued issue to this status. |
| `status:done` | Issues console or maintainer. | The Issues console applies it after the pull request is merged and GitHub has closed the issue. An issue that stays open keeps no status, so you decide whether more work is needed. Merge is also the lifecycle boundary for stopping and deleting that issue's agent session. Issue closure alone does not complete the session, unless its pull request was closed too. An agent should not mark work done while its pull request is still open. |
| `review:pending` | Dispatcher. | An independent provider is reviewing the open PR in a separate session. |
| `review:complete` | Dispatcher. | The review was posted on the pull request. It can request fixes. Reclaiming a ready issue, pushing fixes from the review view or cleaning up after merge removes it. |

The dispatcher creates all workflow labels along with the manual labels at startup, so agent and dispatcher status updates do not depend on someone creating them separately.

The dispatcher uses these status labels for display. If a local process cannot be started, it attempts to restore `status:ready`. Successful process exit does not itself change `status:in-progress`; the host moves the issue to `status:in-review` when it publishes the pull request. In Auto Send mode, or when you press **v**, the other configured provider reviews the PR in a distinct session. If the review requests changes, the dispatcher returns the issue to `status:ready`; otherwise the issue stays in review until merge.

## Routing behavior

[New issues](new-issues.md) from Claude Duet or GitHub follow the same rules. Give them their labels when you create them, or press **l** in the Issues console afterwards.

Auto Send requires readiness and exactly one configured local route for new implementation work. It also handles independent reviews and can recover saved in-progress sessions. Manual **w** lets you choose a provider for an unassigned ready issue.

| Labels | Result |
| --- | --- |
| `status:ready` + `agent:claude` | Start Claude when Auto Send is on. |
| `status:ready` + `agent:codex` | Start Codex when Auto Send is on. |
| `status:ready` + `agent:copilot` | Skipped locally. Repository automation can handle this route. |
| Two or more `agent:` labels | Skipped automatically as ambiguous. |
| `agent:claude` or `agent:codex` without `status:ready` | No new implementation. Other workflow states can trigger recovery or review. |

Resolve multiple `status:` labels before starting work. The picker leaves unrelated labels alone.

## PR Dispatcher labels

On a pull request, `agent:claude`, `agent:codex`, `agent:copilot` or `agent:human` identifies the author. **Review** uses one of `reviewer:claude`, `reviewer:codex` or `reviewer:copilot`. Test assignments use `tester:claude` or `tester:codex`. `test:` holds the [result of your own test](#test-result-labels). Each assignment replaces only labels in its own family. PR Dispatcher leaves linked issue workflow labels to the Issues console.


The PR console checks linked issues in the same repository and recognized Copilot authors as well as PR labels. Conflicting authorship blocks reviews and tests. A reviewer or tester must differ from the author. An assignment label alone never launches a PR job. The only PR label that can is `test:changes-needed`, with Auto Send on.

**D** starts a discussion with the assigned local reviewer highlighted when available. **R** defaults to the identified local author for follow-up work. Neither action changes labels. A manual provider override lasts for that run. After an override, verify the next reviewer is independent of the person or agent who made the fixes.

## Test result labels

After you test a pull request, mark the result on it. You can set the label on GitHub, with **l → Test result** in a PR list, or through Claude Duet if its GitHub access allows it.

| Label | Meaning | What BranchValet does |
| --- | --- | --- |
| `test:changes-needed` | You found problems. A comment on the PR says what to fix. | Sends the PR back to its author, Claude or Codex, which reads the comments and fixes the same PR |
| `test:passed` | You tested this version and it works. | Only shows it. It does not approve or merge |

**Write the comment first, then add the label.** Without a comment or a review, nothing starts.

**With Auto Send on**, the open Issues console sends the PR back on its next poll. **With Auto Send off**, or with only PR Dispatcher open, it appears in what waits for you. Press **R** on the PR to send it back, or ask Duet for `send-back`. The label is enough: the PR does not need a review.

BranchValet keeps the labels true to the version on GitHub:

- **`test:changes-needed` comes off when the work starts**, so the same report starts one agent, also with several consoles open. While the agent works, neither label is there.
- **It comes back if the work ends without new commits**: an error, a decision that waits for you, or an agent that found nothing to change. It does not start by itself again, except after a [usage limit](../README.md#after-a-usage-limit). Press **R**, or take the label off, wait for the next poll and add it again.
- **`test:passed` comes off when new commits arrive.** BranchValet removes it when it pushes. For commits from elsewhere, the open console does it on its next poll. If no console was open, it compares the date of the newest commit with the label, so a commit made before the label and pushed after it can go unnoticed.
- **Merging the base branch** also removes `test:passed`, but keeps `test:changes-needed`, because it does not fix what you reported. A push from an edit discussion or from work on the issue removes both.
- **With both labels**, the newest one counts and the other one comes off.

Auto Send leaves the PR to you if it is a draft, comes from a fork, has no single Claude or Codex author, has an unpushed update or waits for a decision. If its issue has `status:ready` or `status:in-progress`, the work on the issue reads the same comments instead.

**Who can start work this way.** GitHub lets only people with at least the triage role, and apps or workflows with write access, set labels. Anyone can comment on a public repository, but the agent only gets comments by [people with a role in it](security-architecture.md#who-can-take-part). The usual checks run before every push, and you merge.

## State labels for Claude Duet

Off by default. With them on, BranchValet shows the state of the work as one `valet:` label, so that a change can wake [Claude Duet](duet-connection.md#wake-duet-through-github). The label is on the pull request, or on the issue while there is none.

```sh
npm run duet:labels -- on owner/name
npm run duet:labels -- off owner/name
```

| Label | Meaning |
| --- | --- |
| `valet:working` | An agent is writing code, or Auto Send is about to return requested changes. |
| `valet:checking` | Checks, tests, CI or a push are running. |
| `valet:reviewing` | A review is running. |
| `valet:idle` | Work has started, and nothing is running or blocked. |
| `valet:needs-you` | It can't continue without you. The label never says why. |
| `valet:ready-to-merge` | The review passed, GitHub reported no conflicts, and only your merge is missing. |

**These labels only show the state.** BranchValet never reads them, so changing one by hand starts, approves and stops nothing. The other labels on this page keep working as before.

A label changes after its state holds for 30 seconds. If a new stop has the same label as the last one, BranchValet removes the label and adds it again, because GitHub sends no event for a label that is already there. With both consoles open, one of them writes. While no console is open, the last label stays and can be out of date. **PR Dispatcher** alone updates pull requests, not issues.

**Anyone who can read the repository can see these labels and their history**: when BranchValet works, when it waits for you and for how long. Workflows of yours that run on `labeled` will run on these changes too.
