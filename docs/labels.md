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
| `type:feature`, `type:fix`, `type:refactor`, `type:docs`, `type:chore` | What kind of change it is. | Gives the section of the changelog and, without a `release:` label, the level of the version. See [types of change](#types-of-change). |
| `release:major`, `release:minor`, `release:patch` | How much the next version goes up because of this change. | Decides before any other sign. On a release pull request, it sets the version. See [releases](releases.md#how-the-version-is-chosen). |
| `release:none` | The change does not count for the version. | It is still listed in the changelog. |
| `priority:critical` | Highest priority. | Metadata only; the dispatcher does not sort by priority. |
| `priority:high` | Higher than normal priority. | Metadata only; the dispatcher does not sort by priority. |
| `priority:medium` | Normal priority. | Metadata only; the dispatcher does not sort by priority. |
| `priority:low` | Lower priority. | Metadata only; the dispatcher does not sort by priority. |

Exactly one `agent:` label may be used on a locally dispatched issue. Auto Send skips issues with no configured route or multiple `agent:` labels. The legacy labels `claude`, `codex`, and `copilot` are not routing labels.

### Labels of a BMAD 7 project

In a repository [with BMAD 7](bmad.md#issues-of-a-bmad-7-project), three status labels have the names of BMAD, so its agents and BranchValet read the same ones:

| Elsewhere | With BMAD 7 |
| --- | --- |
| No label for it | `backlog`, until the work starts |
| `status:in-progress` | `in-progress` |
| `status:in-review` | `review` |
| `status:done` | None: the issue is closed |

**`status:ready` stays**, because BMAD has no label that says that an agent may start. These are new: `epic`, `story`, `bug`, `spike`, `hitl` and `risk:low`, `risk:medium` and `risk:high`. All the others stay as they are, and a `priority:` is never converted to or from BMAD's P0 to P3.

If the project gives them other names under `[tickets.types]` and `[tickets.status]` in `_bmad/custom/ticketing-store-config.toml`, BranchValet uses those. If two names are the same, or one already means something else here, it says so and keeps its own labels.

**To move the open issues of before**, run `branch-valet labels`. It shows each change and asks before it writes. Closed issues and the old labels stay. You do not have to: BranchValet reads both, and an issue gets the new names with its next change of status.

### Types of change

The [changelog](releases.md#how-the-version-is-chosen) groups what was merged by its type. The type is decided when the work is created, not when the release is prepared.

| Label | For | Section | Raises |
| --- | --- | --- | --- |
| `type:feature` | Something new that people can do or see | Features | Minor |
| `type:fix` | Something that worked wrong and now works, or works faster | Fixes | Patch |
| `type:refactor` | Code reorganized, moved or removed, without a change that people notice | Maintenance | Nothing |
| `type:docs` | Only documentation, plans, specifications or stories | Maintenance | Nothing |
| `type:chore` | Tools, tests, dependencies, builds, CI or settings | Maintenance | Nothing |

**Older labels count too**, so you do not have to label everything again: `bug` and `fix` are a fix, `cleanup` and `refactor` a refactor, `documentation` and `docs` are docs, `chore` is a chore, and `feature` and `enhancement` a feature. With several of them, the first in that order counts. A `type:` label always goes before them.

**The TYPE column of the Issues console** shows the type, or `? none` in yellow if no label says it. On a terminal under 100 columns, a `?` before the title says the same. The pull request list has the `?` too, and there a commit type such as `fix:` in the title or the type of its issue is enough. Press **T** to set it:

- **1** to **5** set a type by hand. It replaces another `type:` label and leaves the rest alone.
- **6** lets an agent read the title and the text and choose. It only fills in what is missing, and only on work by people who [can take part](security-architecture.md#who-can-take-part). If the text does not say enough, it leaves it to you and says so.
- **7** does that for all that lack one, after you confirm.

New work gets its type by itself where BranchValet creates it: in [drafts of new issues](new-issues.md#draft-in-the-issues-console), in [BMAD stories](bmad.md#the-type-of-change) and in [Agent Routing](#who-chooses-the-agent-and-the-level). Nothing waits for a type: work starts and releases are prepared without one.

### Model levels

Every agent turn names its model and effort, so an update of Claude Code or Codex does not change them. These are the defaults. A repository or your personal settings can [change them](settings.md) under `models`:

| Level | Claude | Codex | Grok | Ollama |
| --- | --- | --- | --- | --- |
| Light | Sonnet 5.6, medium effort | GPT-6.2 Sol, medium effort | Grok 4.7, low effort | qwen3.5:4b, low effort |
| Standard | Opus 5.6, medium effort | GPT-6.3 Astra, low effort | Grok 4.7, medium effort | qwen3-coder, medium effort |
| Deep | Opus 5.6, high effort | GPT-6.3 Astra, high effort | Grok 4.7, high effort | gpt-oss:20b, high effort |

The level of an issue applies to its implementation, discussions, reviews and send-backs. If an issue has several model labels, the highest one counts. Conflict fixes, edits of a PR in a discussion, drafts, test analysis and second opinions always use the standard level.

**BranchValet asks each agent which models and efforts your account offers.** This calls no model, so it uses nothing. It happens after the sign-in in `branch-valet setup`, once a day while the console is open, and when you press **a**, open the agent and press **7 Update account**, for example after you change your plan. The list of the agents (**a**) shows what each level runs and everything that your account offers. Then:

- **A model from the table that your account does not offer** gives way to the usual model of your account.
- **A model that you or the repository set** always stays. If the account does not list it, the list of the agents warns you, because its work can fail.
- **An effort that the model does not have** becomes the nearest lower one.
- **Without a list**, for example because the tool did not answer, the last one counts. If there was none, the table does.

### Who chooses the agent and the level

**Agent Routing runs before any new work**, whether Auto Send, **w** or Claude Duet starts it. A ready issue that lacks an agent label or a model label is first read by Claude Opus. It can only read: the issue and a copy of the default branch. It answers with an agent, a level and one sentence of why. Your own labels always stay, and it only fills in what is missing. To skip it, set both labels. If no label says the [type of change](#types-of-change), it adds that one as well.

The console then decides the rest without a model, in this order:

1. An issue that depends on another one, or that changes the same files, goes to the same agent.
2. If the agent has reached its usage limit, the other one takes the issue. Before it runs, an issue that already has an agent label [can move too](../README.md#after-a-usage-limit).
3. If both agents fit, the one with more free development slots takes it, then the one with fewer waiting issues.

The choice becomes labels. **Agent Routing** is the first step of the issue's flow (**f**). It says when Opus reads the issue, and then who works on it: agent, level, model and effort, with the reason below. If there was no analysis, it says why and what runs instead.

**When you start the work yourself**, it begins as soon as Opus has chosen. An agent that you pick stays, and Opus only chooses the level: press **W** to pick one, or set its label. To only choose, without starting, press **i**. Work that ran before, or that comes back with requested changes, keeps its agent and level, and so does work that you resume.

Issues are read one at a time, for at most 5 minutes and 0.50 USD of use each, at API prices. Without an answer:

| What happened | Auto Send | **w** or Claude Duet |
| --- | --- | --- |
| The analysis failed | Tries once more. Then an issue with an agent label starts at the standard level, and one without waits for you | Starts at the standard level, or asks you for the agent if there is none |
| Claude reached its usage limit | An issue with an agent label starts at the standard level, and one without waits for the reset | Same as above |
| The Claude container is stopped or outdated, or Claude is not signed in | Waits and tries again with each poll, because that says nothing about the issue. Set both labels to go on without Claude | Same as above |

**A level that Opus chose goes up by one** when you resume work that failed its checks three times, or when a second review asks for changes. A level that you set never changes.

To see whether the choices are good, run `branch-valet routing`. It lists each issue with its choice, how the work and the reviews ended, and what the analyses used. The records stay on your computer, in `~/.branch-valet/routing`. To turn the analysis off, set `analyzer.enabled` to `false` in the [personal settings](settings.md#personal-settings).

## Workflow labels managed outside the picker

| Label | Owner | When it is applied |
| --- | --- | --- |
| `status:in-progress` | Agent-start automation. | The local dispatcher claims a ready issue immediately before starting its configured agent. A cloud runner should apply it when that agent starts. The manual picker cannot assign it. |
| `status:in-review` | Issues console. | The host applies it after the checks pass, the branch is pushed and the pull request is opened or updated. Pushing fixes from the review view (**V**) or the PR list (**2**) also returns a requeued issue to this status. |
| `status:done` | Issues console or maintainer. | The Issues console applies it after the pull request is merged and GitHub has closed the issue. An issue that stays open keeps no status, so you decide whether more work is needed. Merge is also the lifecycle boundary for stopping and deleting that issue's agent session. Issue closure alone does not complete the session, unless its pull request was closed too. An agent should not mark work done while its pull request is still open. |
| `review:pending` | Dispatcher. | An independent provider is reviewing the open PR in a separate session. |
| `review:complete` | Dispatcher. | The review was posted on the pull request. It can request fixes. Reclaiming a ready issue, pushing fixes from the review view or cleaning up after merge removes it. |

The dispatcher creates all workflow labels along with the manual labels at startup, so agent and dispatcher status updates do not depend on someone creating them separately.

The dispatcher uses these status labels for display. If a local process cannot be started, it attempts to restore `status:ready`. Successful process exit does not itself change `status:in-progress`; the host moves the issue to `status:in-review` when it publishes the pull request. In Auto Send mode, or when you press **v**, the other configured provider reviews the PR in a distinct session. If the review requests changes, the dispatcher returns the issue to `status:ready`; otherwise the issue stays in review until merge.

## Routing behavior

[New issues](new-issues.md) from Claude Duet or GitHub follow the same rules. Give them their labels when you create them, or press **l** in the Issues console afterwards.

Auto Send requires readiness and exactly one configured local route for new implementation work. It also handles independent reviews and can recover saved in-progress sessions. Manual **w** runs Agent Routing first on such an issue, and asks you for a provider if it gives no choice.

| Labels | Result |
| --- | --- |
| `status:ready` + `agent:claude` | Start Claude when Auto Send is on. |
| `status:ready` + `agent:codex` | Start Codex when Auto Send is on. |
| `status:ready` + `agent:copilot` | Skipped locally. Repository automation can handle this route. The console shows [whether Copilot started](#when-an-agent-does-not-start). |
| Two or more `agent:` labels | Skipped automatically as ambiguous. |
| `agent:claude` or `agent:codex` without `status:ready` | No new implementation. Other workflow states can trigger recovery or review. |

Resolve multiple `status:` labels before starting work. The picker leaves unrelated labels alone.

## When an agent does not start

The **Agent** column of the Issues console says why, and the line above the details says what to press.

**Copilot** runs on GitHub, so the console reads its answer in the timeline of each open issue with `agent:copilot`. Only comments by GitHub's own Copilot app count, and only since the issue got `agent:copilot` or `status:ready`.

| Agent column | Meaning |
| --- | --- |
| Starting | No answer yet. It waits up to 5 minutes. |
| No credits | Copilot answered that there are no GitHub AI Credits left. |
| Not started | Copilot answered with another error, which the line above the details shows. |
| Not taken | Nobody assigned Copilot, or it was unassigned. Check the workflow of the repository that assigns it. |
| On GitHub | Copilot has the issue. |

**e** shows each attempt with its time and the full answer. When Copilot did not start, **w** asks whether Claude or Codex takes the issue. The console then reads GitHub again, unassigns Copilot if needed, changes the labels and starts the work. It never changes the agent by itself. To try Copilot again, remove `status:ready` and add it again with **l**, if a workflow of the repository assigns Copilot.

**Claude and Codex** run on your computer. Instead of `queued`, a ready issue shows **Sign in**, **Outdated** (the container has an old image), **Container** (it has unsaved work of another repository), **No Docker** or **Usage limit**. A stopped container is not in the way, because it starts with the work. With Auto Send on, the same appears when Agent Routing waits for Claude.

## PR Dispatcher labels

On a pull request, `agent:claude`, `agent:codex`, `agent:copilot` or `agent:human` identifies the author. **Review** uses one of `reviewer:claude`, `reviewer:codex` or `reviewer:copilot`. Test assignments use `tester:claude` or `tester:codex`. `test:` holds the [result of your own test](#test-result-labels) and `review:changes-requested` a [request for changes](#requesting-changes). Each assignment replaces only labels in its own family. PR Dispatcher leaves linked issue workflow labels to the Issues console.


The PR console checks linked issues in the same repository and recognized Copilot authors as well as PR labels. Conflicting authorship blocks reviews and tests. A reviewer or tester must differ from the author. The labels that can start a PR job are `reviewer:`, `test:changes-needed` and `review:changes-requested`, only with Auto Send on.

**D** starts a discussion with the assigned local reviewer highlighted when available. **R** defaults to the identified local author for follow-up work. Neither action changes labels. A manual provider override lasts for that run. After an override, verify the next reviewer is independent of the person or agent who made the fixes.

## Reviews by label

**With Auto Send on, a `reviewer:` label starts a review.** Put `reviewer:claude`, `reviewer:codex` or `reviewer:copilot` on any open pull request, also one without an issue. The open Issues console starts it on its next poll, when that agent has a free review slot. With Auto Send off, or with only PR Dispatcher open, press **v**.

- **Each version is reviewed once.** The label stays and shows who reviews. New commits get a new review, a review already posted for the newest commit is not repeated. BranchValet adds this label itself when you start a review with **v**, so later commits on that PR are also reviewed.
- **A review that fails does not start again by itself.** Press **v**, or take the label off, wait for the next poll and put it back. After a [usage limit](../README.md#after-a-usage-limit) with a known reset time, it starts again.
- **Without a known author, the label is enough.** Nobody is there to ask, so whoever put the label chose the reviewer. BranchValet cannot check that this agent did not write the PR. Add the author with **l → Author** to be sure. With **v** and no reviewer label, the console asks who wrote it and sets the `agent:` label.
- **A release pull request** gets its `agent:` and `reviewer:` labels by itself, and has [its own rules](releases.md#the-review-by-the-other-agent).
- **It does not start** on a draft, on a pull request from outside the project, when the reviewer is the known author, with two `reviewer:` labels, while the PR is paused, has requested changes or waits for a decision, or while an agent works on its issue. The PR of an issue in review keeps its [own review](../README.md#from-issue-to-merge) by the other agent.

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

## Requesting changes

Put `review:changes-requested` on a pull request when a review asks for changes. Its author, Claude or Codex, then makes them. GitHub does not let you formally request changes on your own pull request, so any review counts here, also one that is only a comment. So do inline comments and plain comments.

On a [release pull request](releases.md#the-review-by-the-other-agent), the texts are written again by the release itself, and no agent edits the branch.

**Write the review first, then add the label**, on GitHub, with **l → Review result** in a PR list, or through Claude Duet if its GitHub access allows it. **l** also takes it off. The label goes on the pull request. On an issue it does nothing.

**The agent gets the request apart from older feedback**: every review, inline comment and comment since the last fixes, without approvals. If there is nothing new since then, it gets the newest review and the comments after it. Without any review or comment, nothing starts.

It starts, waits and comes off like `test:changes-needed`:

- **With Auto Send on**, the open Issues console starts the agent on its next poll. With it off, press **R** on the PR.
- **The label comes off when the work starts**, so one request starts one agent. It comes back if the work ends without new commits, and then waits for you.
- **If you write more while the agent works**, the label comes back after the push and one more round starts for the new part. This does not cover work that runs on the issue: add the label again.
- **Merging the base branch** keeps it.
- **With `test:changes-needed` too**, one agent takes both.

While the label is there, the PR never shows as ready to merge, also after an approval or `test:passed`.

**A review without a decision starts nothing.** If its first line is not a recommendation of Claude or Codex, only you can tell what it asks for. The PR then shows **Read comment** instead of **Ready**, until a newer review decides. A review with only inline comments does not change the state, so use the label.

### Reviews that ask for changes

The Issues console puts `review:changes-requested` on a pull request by itself when a review of its newest commit asks for changes. It does not matter who ran the review: Claude or Codex with `REQUEST_CHANGES` in the first line, or a collaborator with **Request changes** on GitHub. With Auto Send on, the work then starts.

- **Each review is used once.** If you take the label off, it does not come back for that review.
- **The author gets the work.** If nobody knows who wrote the pull request, the agent that did not review it does, and the console adds its `agent:` label. After a review by a person, it is the agent that last worked on it here, or else the first one that you chose. With `agent:human`, Copilot or two agents as author, the pull request waits for **R**.
- **When the issue of the pull request takes the review**, because it is `status:ready` or in progress, nothing is added.
- **A draft, a fork, a pull request of someone else and a release** get no label by themselves.

**After two rounds it is your turn.** The order is review, changes, review, changes. The last changes get no review by themselves, and the list shows **your turn 2/2**. Press **v** for another review, **R** for more changes, or merge. Your own **v**, **R**, **w** or label starts the count again, and so does an approval. Rounds on the issue count too. Changes after your own test do not. Change the limit with [`reviewRounds`](settings.md).

The second review also needs someone to start it: the pull request of an issue and one with a `reviewer:` label get it by themselves. For any other, press **v**.

## State labels for Claude Duet

Off by default. With them on, BranchValet shows the state of the work as one `valet:` label, so that a change can wake [Claude Duet](duet-connection.md#wake-duet-through-github). The label is on the pull request, or on the issue while there is none.

```sh
branch-valet duet-labels on owner/name
branch-valet duet-labels off owner/name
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
