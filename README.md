# BranchValet

BranchValet coordinates Claude, Codex and GitHub Copilot across GitHub issues and pull requests. Create issues by chatting with Claude in the Claude Duet app or directly on GitHub, then use two terminal consoles to assign work, discuss changes, run tests and review feedback. Once you [turn on its session](#connect-claude-duet), Duet can also read the state of the work and ask the consoles to act. **You decide when to merge.**

Install it once and run `branch-valet` in any repository. See [quick start](#quick-start).

| Tool | Open it with | Use it for |
| --- | --- | --- |
| Issues console | `branch-valet`, then **i** | Queue issues, [draft more](docs/new-issues.md#draft-in-the-issues-console) from ideas or files, resume implementation, discuss work and schedule independent reviews. **2** switches to [all open PRs](docs/pr-dispatcher.md#inside-the-issues-console): inspect a PR, publish an advisory review, run tests, discuss feedback or send it back for fixes. **3** switches to the [releases](docs/releases.md#the-release-view), and **4** to the [stories](docs/bmad.md#create-the-issues) if the project plans with BMAD. |
| [Dashboard](docs/terminal-dashboard.md) | `branch-valet`, then **d** | Read-only, for every repository that you use on this computer. Keep in view what waits for you, system failures, running jobs, usage left and PRs, in a second terminal. |

[PR Dispatcher](docs/pr-dispatcher.md), the PR list on its own, is **going away** and only opens from a [checkout](docs/development.md).

The project was called Issue Dispatcher before. If you used it under that name, [migrate your saved data](docs/migration.md) before you start a console.

## How it fits together

```mermaid
flowchart TB
  Duet["<b>Claude Duet</b><br/>chat creates issues"]
  You["<b>You</b><br/>create issues, review and merge PRs"]
  GH["<b>GitHub</b><br/>issues, labels, PRs, Copilot reviews"]

  subgraph Host["Your computer · uses your gh token"]
    Issues["<b>Issues console</b><br/>queue and assign"]
    PRs["<b>PR Dispatcher</b><br/>review, test, push"]
    Gate["<b>Privacy, Security and Tests</b><br/>private data check of commits,<br/>issues and reviews, then keys,<br/>scripts and packages, then<br/>isolated tests"]
    Scheduler["<b>Shared resource scheduler</b><br/>memory and job slots"]
    Issues ~~~ Gate
    PRs ~~~ Scheduler
  end

  subgraph Sandboxes["Docker sandboxes · no GitHub token · each agent reviews the other's PRs"]
    Claude["<b>Claude agent</b>"]
    Codex["<b>Codex agent</b>"]
  end

  Duet -->|"issues · checked by whoever creates them"| GH
  You --> GH
  GH <-->|"read work · push checked commits, post checked issues and reviews"| Host
  Host <-->|"tasks and context · commits and verdicts"| Sandboxes
  Host -->|"alerts when work waits for you"| You
  Host <-.->|"status · actions you confirm · off until checked"| Duet
```

Solid lines work today. The dashed line is built but [off until you check it](docs/duet-connection.md#turn-on-the-session) on your computer.

Both consoles use the privacy and security gate and the scheduler. Claude Duet reaches BranchValet through GitHub and, once you turn it on, through a limited session that reads the status and [sends the actions you confirm](docs/duet-connection.md#act-from-duet). The agents never write to GitHub: the host checks their commits, asks you about any [private data](#privacy-check) in them, then pushes them. New issues and agent reviews pass the same private data check before they are posted. The [architecture guide](issue_agent_orchestration_flow.md) has the details.

### From Duet to BranchValet and back

<img src="docs/duet-flow.svg" width="680" alt="Animated diagram: a request goes down from Claude Duet through the BranchValet Duet session and a shared folder to the BranchValet consoles, and the answer comes back up.">

This needs the session, which is [off until you turn it on](docs/duet-connection.md#turn-on-the-session), and an open console. The shared folder is `~/.branch-valet/bridge`.

<details>
<summary>The same steps as text</summary>

1. You ask Duet for something, like resuming issue 39.
2. Duet sends the session one message with the action, the issue and the state it last saw. Claude shows you that message before it goes out.
3. The session calls `run_action`, which writes `requests/<id>.json`. A [sensitive action](docs/duet-connection.md#act-from-duet) goes through `confirm_action` instead, and you press a confirmation button first.
4. The open console of that repository takes the request, checks that nothing changed and that it still offers that action, and runs it with the same code as its keys.
5. The console writes the result to `answers/<id>.json`. It also updates `out/status.json` when something changes, and every 15 seconds when nothing does.
6. The tool call returns the result, and the session replies. If the action is still running, `get_status` shows how it goes.
7. Duet reads the reply and tells you.

When you only ask for the status, the session reads it from `out/` and no request is written.

</details>

## Quick start

### Install

You need a Mac and [Node.js](https://nodejs.org) 26 or later, which includes npm. BranchValet helps with the rest.

```sh
npm install -g branch-valet
cd my-project
branch-valet
```

`my-project` is any folder of a repository that is on GitHub. No path is needed. If you use nvm, run `nvm alias default 26` first, so that [new terminals find the command](docs/first-run.md#if-something-fails).

**The first time in a repository**, a screen lets you choose your agents and shows what is missing: Git, the GitHub CLI, Docker Desktop (4.86.0 or later), Python 3, the Docker images, the sign-ins and the labels on GitHub. It can install the programs with Homebrew or send you to their official pages, and asks before each change. See [the first time](docs/first-run.md).

After that, `branch-valet` opens the start menu, and nothing starts until you choose. It describes the selected option as you move:

| Key | Opens | Directly |
| --- | --- | --- |
| **i** or Enter | The Issues console | `branch-valet issues` |
| **d** | The [dashboard](docs/terminal-dashboard.md) | `branch-valet dashboard` |
| **c** | The [Duet connector](#connect-claude-duet) | `branch-valet duet` |
| **r** | The [release check](docs/release-check.md), which it adds to this project on GitHub | `branch-valet release-check` |
| **s** | The [setup](docs/first-run.md): choose agents, sign in and install what is missing | `branch-valet setup` |
| **b** | The [guide to plan with BMAD](docs/plan-guide.md), while the project has something left to plan | `branch-valet plan` |

Each one uses its own terminal, and closing it returns to the shell. Only the release check, the setup and the guide go back to the menu. The dashboard and the connector open once each: while one is open, the menu blocks its option and opening it directly stops with a message. See [all commands](docs/commands.md).

To update, run `branch-valet update`, or choose it when the start offers a [new version](docs/updates.md#new-versions-of-branchvalet). To uninstall, see [below](#uninstall). To work on BranchValet itself, use a [checkout](docs/development.md).

### Open the console

All the work happens in the Issues console. Navigate between its views with **1** for the issues, **2** for the pull requests and **3** for the releases. A project that [plans with BMAD](docs/bmad.md#create-the-issues) also has its stories on **4**. **If you left Auto Send on in this repository, agents can start work as soon as the console opens.**

If an Issues console is already open for the same repository on this computer, the new one says so and opens only if you press **y**. Two of them could start the same issue.

In the console, press **a** for the list of agents, then the number of one, then **1** to start the agent and proxy. Press **r** there and confirm with **y** to restart them, for example after an update. Restart follows the rules of Stop, so it refuses while an agent is working. It rebuilds changed images before it stops anything. Use **6** to sign in. The [row and the list of the agents](#agents) are the same in the issues, the pull requests and the releases. See [sandbox setup](tools/agent-sandbox/README.md) for Docker requirements and sign-in alternatives.

> [!WARNING]
> **Each provider runs in one agent container, for one repository at a time.** When you start a provider from a console of another repository, BranchValet destroys that container and its volumes and starts a clean one, so no checkout, cache or conversation carries over. Only the provider sign-in is kept, in a separate volume that every repository shares. BranchValet asks first only if there is agent work that is not on this computer yet. Inside a container, the issues and PRs of one repository are not isolated from each other. See [changing repositories](docs/container-reset.md).

The first-time screen also downloads the security tools. `branch-valet security-setup` does it again: it pulls the pinned OSV-Scanner and [Gitleaks](#privacy-check) images and prepares the [offline npm database](#offline-dependency-scanning). Without the Gitleaks image nothing is pushed, and no issue or review is posted.

### Start the issue queue

**Auto Send is off in each new repository.** Start work with **w**, or press **A**, then **y**, to turn Auto Send on. The console first shows which issues are waiting to start. Eligible work can then start on the next poll. BranchValet remembers your choice for each repository, on this computer. The console also creates the standard labels that are missing, in the repositories that you accepted.

When [several people](docs/several-people.md) work on a repository, each BranchValet takes the issues that are assigned to its person or to nobody.

### Connect Claude Duet

This is optional and needs [Claude Code with Remote Control](docs/duet-connection.md#turn-on-the-session). Keep a console open, and run this in another terminal, or choose **Duet connector** in the menu of `branch-valet`:

```sh
branch-valet duet
```

It checks its limits the first time, then opens the **BranchValet Duet** session. While it is open, you can ask Duet what waits for you and [ask it to act](docs/duet-connection.md#act-from-duet), such as resuming an issue. Sensitive actions also need a button that you press. `branch-valet duet alerts` tries the sound and the notification, and `branch-valet duet-labels on owner/name` shows the state of the work as [GitHub labels](docs/labels.md#state-labels-for-claude-duet).

## Create issues

Start in the **Claude Duet** app: chat with Claude about what you want, and Claude creates the GitHub issues. When needed, create an issue manually on GitHub. The Issues console lists open issues from either route on its next poll. It can also draft issues from an idea or a file with **n**. BranchValet checks only the issues it creates itself for [private data](#privacy-check). In Duet or on GitHub, whoever creates the issue checks the text first. See [creating issues](docs/new-issues.md).

## From issue to merge

**With Auto Send on, labels drive the work until a PR waits for you.** An issue with `status:ready` is first [read by Claude Opus](docs/labels.md#who-chooses-the-agent-and-the-level), which chooses its agent and model level, and then starts. If you set those labels, it starts on the next poll with your choice. When the work passes the checks, the host opens the PR and the other local agent reviews it, so both need to be signed in. Requested changes go back to the author, and after two of those rounds the work waits for you. If your own test finds problems, write them in a comment on the PR and add the label [`test:changes-needed`](docs/labels.md#test-result-labels): the PR goes back to its author. On a PR without an issue, a [`reviewer:` label](docs/labels.md#reviews-by-label) starts its review. Auto Send is off by default.

**When the work stops, the console says why.** The issue shows a state such as Privacy, Keys, Risk, Deps or Held, **f** shows the reason and the next step, and **U** opens the decision. Both consoles show what waits for you at the top, with a sound and a [notification](docs/duet-connection.md#alerts) when something new comes up.

1. [Create the issue](docs/new-issues.md) in Claude Duet or on GitHub. In the Issues console, select it and press **l** to assign `status:ready`. You can also set the route, `agent:claude` or `agent:codex`, and the model level. Auto Send can claim the issue. With Auto Send off, press **w** to start it.
2. The agent commits on `agent/issue-N`. After the privacy and security checks and isolated tests pass, the dispatcher pushes the branch, opens or updates the PR under the issue's title and moves the issue to `status:in-review`. Existing tests that got [weaker without a reason](docs/test-guard.md) send the work back to the agent first.
3. Choose the review path below. In the PR list (**2** in the Issues console, or PR Dispatcher), **d** shows the diff, **t** starts isolated npm tests and **D** opens a discussion: **D → 1 → 1/2** is read-only, and **D → e → 1/2** is an edit discussion where the agent can try changes, run tests and commit. When you ask it to update the PR, the dispatcher checks, pushes and comments. Commits it leaves unpushed open in **u** Review update, where **P** runs the privacy and security checks, tests and the push as one pipeline.
4. Add instructions on GitHub with **o**. Use **R** in the PR list to send a reviewed PR back for fixes. Check the new commits and press **v** for another review.
5. Follow the PR from its issue: the **PR** column in the Issues console shows the PR number and, on terminals at least 100 columns wide, the same **Y S T P R** steps as PR Dispatcher (Privacy, Security, Tests, Push, Review). The column before it says how the work stands: `✓ PR opened`, `✓ Ready` to merge, `Checking` while GitHub looks for conflicts, `Changes queued` or `! Changes asked` when a review [asks for changes](docs/labels.md#requesting-changes), `! Read comment` for a review without a decision, `! Check PR` when the PR needs you for something else, `Interrupted`, `✗ Failed` or a decision for you. The selected issue shows the whole sentence, such as `✓ PR #61 opened · review next`, with the next step, and **f** opens the full flow and history, including progress on review feedback. Check the findings, CI and GitHub requirements. Merge on GitHub when satisfied. BranchValet never merges PRs. After the merge, the Issues console marks the closed issue `status:done`, and the agents' checkouts of that PR are removed unless they hold work that was never pushed.

**To release a version**, press **3** in the Issues console, then **w**, and choose Claude or Codex. BranchValet opens a pull request with the new version and a changelog of everything merged since the last one. When you merge it, it tags the version and creates the GitHub release. It never deploys. See [releases](docs/releases.md).

### After a usage limit

When the Claude or Codex account reaches its limit, the work is kept and the issue shows **Usage limit** with the reset time. What happens next depends on Auto Send:

- **Off or paused:** nothing starts by itself. Resume with **w** after the reset.
- **On:** the console resumes the issue with the same agent about five minutes after the reset, on its next poll. It does so once for each limit reached. Until then it starts no other work or review with that agent.

**The other agent takes what was not begun**, with Auto Send on, once its own issues have their slots:

- **Issues that never ran.** The `agent:` label changes, and **Agent Routing** in the flow (**f**) says why. An issue that depends on unfinished work of the first agent waits with it.
- **Corrections of a PR**, after a review or your test. The other agent becomes the author in the labels of the PR and its issue, and the first one reviews the new commits after its reset.

Work that was begun stays with its agent, which has its commits and its conversation. If the other agent is at its limit too, or needs its container or a sign-in from you, everything waits. Work that you start with **w** goes to the agent of the label, and **W** picks another one. Releases have [their own rules](docs/releases.md#when-an-agent-reaches-its-usage-limit).

**It needs the console open and the computer awake** at that time. BranchValet [keeps the Mac awake](#keep-the-mac-awake) for resets within six hours. Otherwise it resumes when both are back. If the agent did not say when the limit resets, or needs more credits, the work waits for you. As with all work of Auto Send, resumed work uses your quota and pushes when its checks pass.

The limit belongs to your account, so your own Claude or Codex sessions count too. BranchValet learns about it only when one of its agents runs into it.

### Pause an issue or PR

Press **Space** on an issue or a PR, then **y**, to set it aside. An issue and its PR pause together, from either list.

- **Its agent stops**, and its work is kept. Work on the PR, such as fixes or a push, cannot be stopped, so it first runs to its end.
- **Nothing starts on it**, by hand, from Duet or with Auto Send, until you press **Space** and **y** again. Then an agent that the pause stopped continues its work.
- **The pause is saved**, so it also counts after you close the console. PR Dispatcher does not know about it.

**P** pauses everything instead: no new work starts on any issue, and agents that already run go on. It lasts until you resume or close the console.

### Keep the Mac awake

An idle Mac goes to sleep, also with the screen locked, and then agents stop and Auto Send starts nothing. BranchValet holds that back with macOS's own `caffeinate`, and the top line shows **awake**. It does so while:

- **An agent works** on an issue, a PR, a review or a draft, also after you close the console. A discussion does not count, because it waits for you.
- **Auto Send has work to start** and the console is open. If nothing starts for 30 minutes, for example because an agent needs a sign-in, the Mac can sleep again until the queue changes. Work that waits for a usage limit counts when the limit resets within six hours.

The screen still locks and turns off. **The Mac still sleeps if you close the lid**, choose Sleep or run out of battery, and work goes on when it wakes. On battery this uses more charge. To turn it off, set `keepAwake` to `false` in the [personal settings](docs/settings.md#personal-settings) and reopen the console.

### Close the console while agents work

You can close the Issues console, or its terminal window, while work runs. It goes on as long as the computer is awake and Docker runs. When you quit with **q**, the console lists what goes on. Open it again on the same project to see that work as running, with its output, or how it ended.

| Work | Without a console |
| --- | --- |
| Work on an issue | Runs to its end, including the checks, the push and the PR |
| Fixes for a PR (**R**), conflicts and the push pipeline | Same |
| Review of an issue's PR | The agent finishes. The review is posted when a console opens |
| Review or test started from the PR list, discussions, drafts and live tests | End with the console. **q** waits for a review or test, but closing the window does not |

- **The checks do not change.** A privacy, security or package decision still stops the work before anything is published, and waits for you.
- **Nothing new starts** without a console, not even with Auto Send on.
- **To stop work, stop it before you quit**, with **s**, or open the console again. Quitting used to stop the agents of issues, and no longer does.
- **One console follows each job.** A second one leaves that issue or PR alone, and takes over if the first one closes.
- If the computer restarts, the work ends. Its files and commits stay in the checkout. An issue shows `Interrupted` and **w** resumes it. A PR update halts at its step.

The standalone PR Dispatcher (`npm run prs`) still ends its work when it closes.

### When versions diverge

Issue work and PR work (**R**, **x**, **D → e**) use separate checkouts of the same branch. A checkout that is only behind catches up before the agent starts. If it and GitHub both have new commits, the work stops before the agent starts. Press **U** to compare them:

- **c** switches the diff: ours against theirs, what ours changed, what theirs changed. **l** lists the commits of each side. **o** opens the diff in Sublime Text.
- **m** merges both. The agent resolves conflicts.
- **t** accepts theirs, the version on GitHub. The commits of the checkout stay in it as a backup until cleanup.
- **u** accepts ours, the version of this checkout. The next push undoes what the other side changed.
- **D** discusses it with the agent. **Esc** decides later.

Choices need **y**. Every choice keeps GitHub's commits in the history, so nothing is force-pushed, and the privacy and security checks and tests still run. If either side moves after you decide, you are asked again.

### When the base branch moves

Another PR can be merged while finished work waits for your decision, or while its tests run. BranchValet then updates the work by itself:

1. It merges the new base branch into the work. Git does it alone when nothing conflicts. Conflicts go to the agent that did the work, and its summary is added to the PR.
2. Everything you had accepted in Privacy and Security was about the older code, so it no longer counts. Both checks run again on the merged code and ask you about what they find. A rejection stays valid: the agent gets it with your instructions.
3. The isolated tests run on the merged code before the push.

If the base branch moves three times while the tests of one run are running, the work pauses. **w** continues it without a new agent turn, unless there are conflicts. The same applies to a merge that the agent could not finish.

This happens when work resumes or is about to be pushed. It does not watch the PRs that are already open: for those, use **x**. An edit discussion of a PR also stops instead of merging. So does a checkout that changed after you were asked, and the message says what changed.

### Read a review and act on it

Once a PR has a review, press **V** on its issue or in the PR list. The view shows every review, newest first, with its commit, then the inline comments and the conversation.

- **o** opens it in Sublime Text and **g** opens the PR on GitHub. **d** shows the diff.
- **D** discusses it with an agent. First choose **1** for read-only or **e** for edit mode, then the agent. While the PR cannot be edited, for example because a review is pending, the button says why.
- When you ask the agent to update the PR and exit, the security checks, the isolated tests and the push run right away, with every step on screen. Commits it leaves unpushed wait under **u** Review update.

In the Issues console, a push from this view or from the PR list returns the issue to `status:in-review` and clears `review:complete`, so the next review covers the new commits. While an edit is open or waiting to be pushed, Auto Send leaves the issue alone. With Auto Send on, requested changes go back to the agent right away, so turn it off if you want to read reviews first.

### Fix an issue in a discussion

**D** on any issue starts a discussion in its checkout. First you choose the mode, then the agent. On a held issue the agent is the one that worked on it. **W**, the number of an agent and then **2** does the same, with the agent first. The modes are:

- **1** **Read-only:** the agent reads the code and answers. It cannot change files, commit or publish.
- **e** **Edit mode:** the agent can also change files, run checks, merge the base branch to resolve conflicts and commit. It cannot reach GitHub.

In edit mode:

- **To publish what you agreed,** ask the agent to update the pull request, then exit. The privacy and security checks, the isolated tests and the push start by themselves, and the pull request is opened or updated. An issue in review goes back to `status:in-progress` until then. If something is missing, such as a merge of the newest base branch, the agent finishes it first.
- **If you exit without asking for that,** nothing starts. The commits stay in the checkout and **w** continues the work.

No discussion merges or closes a pull request. You do that on GitHub.

### Choose a review path

| Trigger | What happens | What happens next |
| --- | --- | --- |
| Issues console **v**, or Auto Send on | The other provider inspects the issue branch in a separate checkout without GitHub access and ends with a verdict. The dispatcher posts it as an advisory review of that commit, which PR Dispatcher shows like its own. | Requested changes return the issue to `status:ready`. Press **w** to send it back, or let Auto Send do it. `review:complete` records a posted review, not a GitHub approval. |
| **v** in the PR list or PR Dispatcher, with Claude or Codex | The provider analyzes the description and diff. The host immediately posts its `APPROVE` or `REQUEST_CHANGES` recommendation as an advisory comment under your GitHub account. | You choose whether to discuss, send back or merge. The recommendation alone does not requeue the issue. |
| **v** in the PR list or PR Dispatcher, with Copilot | The host requests a GitHub-hosted review. | Copilot publishes its own findings. The labels of the issue stay as they are. |

In the PR list of the Issues console, **v** on the PR of an issue in review offers the other local agent, which starts the first path so the issue's labels move with it, or Copilot.

For manual control over review and revision, turn off Auto Send before the issue enters review. PR Dispatcher blocks a new review while a linked issue has `review:pending`. See the [architecture and session lifecycle](issue_agent_orchestration_flow.md).

## Keyboard reference

Use **↑/↓** or **j/k** to select an item, **Tab/Shift+Tab** to switch menu rows, **←/→** to choose an action and **Enter** to activate it. **Esc** goes back one level. The divider above a submenu shows its parent. **PgUp/PgDn** scroll details. In both lists, **z** moves the arrows into the pane below, such as the details or the flow of an issue. There **↑/↓**, **Space** and **Home/End** scroll, and **z** or **Esc** takes the arrows back to the list. With the flow open, **Esc** closes it instead. In the PR list, the same keys scroll full-screen views, and **Tab** in a changed files list moves the arrows into the diff.

The mouse wheel or trackpad works in every view of both consoles, on whatever is under the pointer. Over the list of issues, PRs or new issues it moves the selection. Over the pane below, it scrolls the details, flow, output or jobs. In diffs, reviews and decision screens it always scrolls the text, also while the arrows choose a file. To select text in the consoles, hold **Option** in iTerm2 and VS Code, **Fn** in Terminal or **Shift** in most others.

| Key | Issue list | PR list and PR Dispatcher |
| --- | --- | --- |
| **1** / **2** / **3** | Go to the issues, the pull requests or the [releases](docs/releases.md#the-release-view), always from the first line of the screen. From the issues, **2** opens the PR of the selected issue. Inside an open menu, they choose from that menu | Same. PR Dispatcher has only its own list, where they only choose from a menu |
| **w** | Start or resume implementation. New work gets its agent and level [from Opus first](docs/labels.md#who-chooses-the-agent-and-the-level). If the PR of an issue in review has conflicts, same as **x** with the PR's own agent | Start assigned review or test |
| **i** | On a ready issue without an agent or a model level: [let Opus choose them](docs/labels.md#who-chooses-the-agent-and-the-level), without starting the work | — |
| **d** | Same as **w** | View diff |
| **r** | Refresh from GitHub | Refresh from GitHub |
| **a** | [Agents](#agents): the list below, again for the whole screen, and a third time to close it | Same, also in the releases |
| **A** | Turn Auto Send on or off, after **y**. The choice is saved | — |
| **Space** | [Pause](#pause-an-issue-or-pr) the selected issue, or resume it, after **y** | Same, for the PR and its issue. PR Dispatcher has no pause |
| **P** | Pause all, so that no new work starts, or resume, after **y** | — |
| **s** | Stop the agent of the issue, after **y** | — |
| **W** | Pick the agent, then **1** work or **2** discussion | — |
| **O** | — | Activity of the running work |
| **V** | Read the review of the issue's PR, then discuss, fix and push from there | Read the reviews of the PR |
| **D** / **R** | **D**: [discuss the issue](#fix-an-issue-in-a-discussion) with an agent, read-only or in edit mode. In a review, it discusses the review | Discuss reviews / send back for fixes |
| **t** | — | Run tests |
| **f** | Flow of the issue. Press **f** once to open it below the list, again to give it the place of the list, and a third time to close it. **Esc** closes it at any point. It shows every step from ready to merge, the next action, the agent's work and its PR. While something runs, a fixed **Now** line above it says which agent works, on which step and for how long, also after you scroll. While requested changes are addressed, the steps before them that passed take one line. **E** shows them all, and hides them again. The button stays highlighted while it is open. **o** then opens the PR on GitHub | Flow of the PR, with the same three steps: completed steps, history and next actions, and the same **E** |
| **x** | Fix the conflicts of the issue's PR with the base branch and rerun the checks. Choose the agent, then **P** to push the result or **h** to hold it. The view does not change | Same, for the PR |
| **n** | New issues: draft one from an idea or import from a file | — |
| **U** | Review privacy or security findings or package requests, or compare diverged versions | Same |
| **v** | Independent review of an issue in review, by the other provider | Start review or re-review |
| **u** | Open the [usage page](#usage-of-the-agents) in the browser | Review an unpushed edit and run the push pipeline (**P**) |
| **b** | — | Live test: run the checked update or the PR head in a sandboxed container and open it in a throwaway local browser profile |
| **T** | Set the [type of change](docs/labels.md#types-of-change) for the changelog, by hand or with an agent. A yellow `?` marks what has none | Same. In the releases, confirm the types that nobody gave |
| **l** | Edit issue labels | Set author, reviewer, tester or the result of your test |
| **e** | Last task output | Local reports for this revision |
| **S** | [Captures](docs/local-captures.md) of what changed on screen: open their folder or delete them. Only shown when there are any | Same, for the PR |
| **L** | — | Persistent PR logs |
| **m** | Stats | Stats |
| **J** | Shared jobs | Shared jobs |
| **g** | Go to the running work: the PR or issue of each job in turn | Same. PR Dispatcher only has PR work |
| **o** / **q** | Open on GitHub / quit | Open on GitHub / quit |

The header is animated while anything runs. Under it, the issues and the releases have a line for each job, with its agent, issue, PR or release, current step, time and container. The pull requests keep the number of agents, and **J** shows the jobs. The details of an issue or PR show the same for its own work, on more rows when one is too short. In both lists, the animation at the left of a row marks an issue or PR that something works on here. A `status:in-progress` label alone does not show it. Most work [goes on after you quit](#close-the-console-while-agents-work). A review or test started from the PR list has to finish first: a notice names it, and **g** goes to it.

In the issue label picker, toggle with **Space** or **Enter**, press **a** to apply or **Esc** to cancel. Priority labels are informational. See the [label and routing guide](docs/labels.md).

## Agent configuration

Each agent has its own folder with everything that is particular to it. Claude, Codex, Copilot, [Grok](docs/grok.md) and [Ollama](docs/ollama.md) come with BranchValet, and `branch-valet setup` lets you choose which ones you use. An agent that arrives with an update stays off until you choose it. See [how to add an agent](docs/adding-an-agent.md).

**Settings.** Nothing needs to be configured. A repository can [share labels, models and limits](docs/settings.md#shared-settings) with everyone who works on it, and your [personal settings](docs/settings.md#personal-settings) change the rest on this computer. `branch-valet setup` changes which agents you use.

**Models.** Every turn runs with a fixed model and effort, in three levels: light, standard and deep. Before new work starts, Claude Opus reads the issue and chooses its agent and level, unless you set those labels. This is **Agent Routing**, the first step of the flow (**f**), which shows the agent, level, model and effort. See [model levels](docs/labels.md#model-levels). `branch-valet routing` shows what it chose and how the work went.

**Who can take part.** On a public repository, agents only work on issues, comments, reviews and pull requests by [collaborators](docs/security-architecture.md#who-can-take-part), and on Copilot's reviews.

**GitHub access.** You approve and merge every PR yourself. The consoles use your GitHub CLI token (`GH_TOKEN`, `GITHUB_TOKEN` or the saved `gh` token) on the host for every read and write: fetches, pushes, PRs, labels and comments. Pushes and comments appear under your account. **Agents get no GitHub token.** The host prepares their checkout and supplies the issue, PR, comments and diff. Prefer a fine-grained token limited to the target repositories with **Contents**, **Issues** and **Pull requests → Read and write**, without **Workflows**. The consoles need no change when you replace the token. A broader token also accepts CI file changes, so the dispatcher asks you to accept their exact content in the security review before pushing any. Protect the default branch with a ruleset that requires a reviewed PR and allows no bypass. See [security architecture](docs/security-architecture.md).

## Agents

The last row of the menu shows the agents that you use, in the issues, the pull requests and the releases:

```text
[a] Agents (% left)   ⠋ Claude 62%   ● Codex 14%
```

| Symbol | Meaning |
| --- | --- |
| `▲` red | It needs you: sign in, restart an outdated or half running container, start Docker, or decide on unsaved work of another repository |
| `◔` yellow | It reached its usage limit |
| `⠋` green, moving | It works, or its containers start or stop |
| `●` green | It is running and free |
| `○` gray | It is stopped, or not read yet. Work starts it by itself |

The first that applies is shown. The percentage is what is **left** in the usage window that has the least, and an agent that did not report its usage has none. When the agents do not fit, all the percentages go. If they still do not fit, those that need you come first, and the end of the row says how many more there are.

**a** opens the list below, with what each agent does, what is left in each window and what to do. Press it again for the whole screen, and once more to close it. **Esc** closes it at any point. A number, or **Enter**, opens the menu of an agent: **1** start, **2** stop, **r** restart, **3** details, **4** shell, **5** agent activity, **6** sign in, **7** read your account again: [its models](docs/labels.md#model-levels), its plan and its usage, **8** sign out. After you change your plan, press **7**. If the old limit stays, or the agent does not say its plan, such as Grok, sign in again with **6**: the old sign-in works until the new one is done, and a usage limit from before it no longer holds back work. Stop, restart and sign out ask first. Copilot works on GitHub, so it has no menu. `branch-valet setup` changes which agents you use.

## CPU and RAM

Press **m** and toggle **1** Machine, **2** Agents and **3** Containers independently. Press **Esc** to return. Each running console remembers its own selection until exit. Issues starts with Machine enabled. PRs starts with none of them enabled.

Machine shows host CPU and used/total RAM. Agents shows shared Claude and Codex container totals across sessions. Containers includes agents, proxies, Blender and temporary PR workers. Each container appears once. Docker CPU can exceed 100% across cores. A dash indicates no measurement. These readings cannot attribute usage to a single issue or PR.

## Reading results

Both consoles render Markdown headings, lists, checkboxes, emphasis, links, quotes, tables and code blocks. Set `NO_COLOR=1` for plain styling. PR diffs, diagnostic logs and raw test output keep literal formatting. Rendering leaves published Markdown unchanged.

- **Issue output** — Press **e** for the latest work, review or discussion output. Press **r** to reload. The viewer reads the last 64 KiB of its log, which only your user can read. BranchValet [keeps the logs](docs/duet-connection.md#job-logs) in `~/.branch-valet/job-logs` for 14 days. Check the final message even after a successful exit.
- **Images in discussions** — In issue and edit discussions, press **Ctrl+\\** to view screenshots and renders the agent shares. See [viewing images](docs/pr-dispatcher.md#interactive-discussion).
- **PR output** — Press **L** for [persistent event logs](docs/pr-dispatcher.md#diagnose-failed-work) or **e** for the current session’s report. Retry failed publication before closing the console. Logs can contain sensitive data, including echoed issue discussion input.

## Further reading

- [The first time](docs/first-run.md) covers the choice of agents, what is installed and what each step changes.
- [Commands](docs/commands.md) covers every `branch-valet` command and which repository it uses.
- [Starting a project with BMAD](docs/plan-guide.md) covers the guide from an idea to the first stories.
- [Planning with BMAD](docs/bmad.md) covers how the stories of a project become issues.
- [Settings](docs/settings.md) covers what a repository shares and what is only yours.
- [Several people](docs/several-people.md) covers how a team splits the issues.
- [Architecture and workflow](issue_agent_orchestration_flow.md) covers how the consoles, workers and GitHub interact.
- [Creating issues](docs/new-issues.md) covers Claude Duet, GitHub and drafting from ideas, todo lists and notes in the Issues console.
- [Connection to Claude Duet](docs/duet-connection.md) covers alerts, the status files, acting from Duet and waking it through GitHub labels.
- [Dashboard export](docs/dashboard-export.md) covers the JSON file with the issues, PRs and runs of each repository.
- [PR guide](docs/pr-dispatcher.md) covers review decisions, interactive discussion, tests and follow-up.
- [Releases](docs/releases.md) covers how the version is chosen, the changelog, the tag and the settings of each project.
- [Release check](docs/release-check.md) covers how to install the check of the version and the changelog on GitHub, with the settings on GitHub.
- [Test guard](docs/test-guard.md) covers how BranchValet notices deleted, skipped or loosened tests, and what an agent has to explain.
- [Screenshots and documentation images](docs/documentation-images.md) covers why agents publish no screenshots and how other images are kept small.
- [Local captures](docs/local-captures.md) covers the folder with screenshots of each change, their screen sizes and when they are deleted.
- [System failures](docs/system-failures.md) covers how BranchValet tells failures of the computer from those of the work.
- [Headless Blender](docs/blender.md) covers the optional offline queue hosted by the Issues console.
- [Migration from Issue Dispatcher](docs/migration.md) covers keeping sign-ins, sessions and local records after the rename.
- [Agent sandbox](tools/agent-sandbox/README.md) covers persistent volumes, sign-in, runtime policies and screenshots.
- [Changing repositories](docs/container-reset.md) covers what happens to an agent container when another repository needs it.
- [Updates](docs/updates.md) covers new versions of BranchValet, the agent tools, the base images and how long a new version waits.
- [Security policy](SECURITY.md) covers how to report a vulnerability in private.
- [Working on BranchValet](docs/development.md) covers the checkout, its scripts and the tests.

## Verification before publication

Restart any outdated provider containers from the console (**a**, its number, then **r**) after updating the sandbox. The bundled launchers gate both issue work and PR **Send back**. The agent works locally, writes tests, runs the project checks, reviews its diff once, fixes the findings, simplifies the change once and reruns the checks. Both guides ask for one self-review pass and one simplification pass, and limit minor fixes to three. These are instructions to the model. The host enforces the verification budget.

The host checks the submitted commit in a clean offline Docker container. npm projects need a v2 or v3 lockfile with integrity-pinned public registry packages. A repository can [start without `package.json`](docs/security-architecture.md#new-projects): the first issue creates it. Projects with several packages (npm workspaces) are not supported yet. The runner uses `npm run check` when available. Otherwise it runs optional typechecking, required `npm test` and an optional build. Unsupported projects and unrecognized lockfile edits require manual review. No unverified branch is published by these launchers.

The first two failed checks return diagnostics to the original implementation session. Failure three holds the task for user review. Infrastructure errors have a separate retry budget and timeouts stop for investigation. Issue work stays in progress with automatic recovery disabled for held tasks. Inspect the history with **f**, discuss with the agent and use **w** to resume. In PR Dispatcher use **f** and confirm **R** again with the original provider. An explicit restart after exhaustion grants three fresh checks. The dispatcher also pauses after [two rounds of changes](docs/labels.md#reviews-that-ask-for-changes) that reviews asked for.

The workflow view shows observed stages and recent diagnostics. Development stages depend on agent reports. Verification and publication come from the host. State survives restart in `~/.branch-valet/verification` with separate issue and PR records. Treat this directory as private because it includes test output. The gate governs the bundled work launchers only. Manual pushes, interactive credentials and other clients require separate repository controls.

Run `sh tools/agent-sandbox/tests/gate-smoke.sh` with the sandbox image available to exercise two failed checks, two repairs and a successful local push using a simulated provider and GitHub CLI.

## Security and package decisions

Both work launchers pause on findings. Select the task and press **U**, or [decide from Duet](docs/duet-connection.md#act-from-duet). Both consoles use the same screen and menu, with ←/→ and **Enter** or the shortcut keys. Pending decisions survive a restart. Press **Esc** to leave a request pending. Review the displayed revision, package names, exact versions, dev/runtime scope and agent-provided reasons. Treat these reasons and code snippets as untrusted text.

| Status | Controls |
| --- | --- |
| Privacy [U] | One row per private value that a push, a new issue or a review would publish. See [privacy check](#privacy-check). |
| Keys [U] | One row per key or credential that a push would publish. It belongs to the Security step, before its other findings. |
| Risk [U] | An agent's short summary of the whole run, then one flagged file per row with your decision, how many warnings it has, the reason and the agent's verdict. The selected file's rules and diff are below, with ⚑ on matching lines. **a** accepts the file, **x** rejects it, **A** accepts the rest and **s** submits. **w** opens the warnings of the file, so that you can accept some and reject others, each with its line and your reason. A warning is a line that matched a rule, or a block of changes in a file that can run code. CI files are confirmed here too. **Tab** moves the arrows into the diff, **v** opens it full screen and **o** opens it in Sublime Text. **i** asks Claude or Codex about one file or repeats the summary. Rejected files and warnings go back to the author together, with your reasons and instructions. After a new commit, a file that you reviewed only asks about what changed since that commit and about what you rejected and is still there. Every later change in it is asked, also where no rule matches, and you still confirm each review with **y**. **D** declines and opens an edit discussion with the author to fix the problem in place. A decision is saved only by pressing **y** on the confirmation. |
| Deps [U] | One package per row with its reason below. **A** approves all. Use the arrows and **Space** to select individual packages, then **Enter** and **y** to confirm. Selecting none declines all. **D** declines and opens an edit discussion instead. |
| ✗ Failed | An error stopped the work, such as failed verification or an agent that could not start. The line under the list says at which step and why, for example which test failed. **f** shows the exact step, the failed tests with their errors, or the findings. **D** in the issue menu opens a discussion with the author's provider that starts from the reason and the last verification output. Resume with **w** afterwards. |
| Usage limit | The Claude or Codex account reached its limit. The line under the list says which one and when it resets, in your local time. The work is kept: resume with **w** after that. With [Auto Send on](#after-a-usage-limit), it resumes by itself. |
| ! Needs you | Nothing broke, but the agent ended without submitting, for example to ask something, or a limit was reached. **e** shows the output. **D** and **w** work as above. |
| Resume | A decision was saved. If the automatic launch was unavailable, use **w** for issue work or **R** with the same provider for PR fixes. |

If any package is declined, type instructions and press **Enter**. For example, “Use String.padStart for alignment and omit the optional chart.” Press **y** to confirm and resume the original provider. If the base branch moved while the request waited, the work is [updated and inspected again](#when-the-base-branch-moves). A checkout that something else changed discards the decision and stops, with what changed. Approval covers direct packages and their npm-resolved transitives. The isolated installer uses exact direct versions, ignores lifecycle scripts, and receives only manifests. New high or critical audit findings require separate review before installation. The agent receives the updated manifests and installed modules. Pauses consume no test repair attempts.

Agents can use `npm uninstall --offline --ignore-scripts --no-audit --no-fund NAME` in an already provisioned checkout. If npm needs missing cached files, add `--package-lock-only` to update the manifests and rely on the clean verification install. The latter leaves local modules unchanged. The gate allows strict removals. It stops on unrelated changes to retained lock entries.

Run `APPROVAL_TEST=1 sh tools/agent-sandbox/tests/gate-smoke.sh` to include a script alert, partial package approval and installation from the public registry in the local fixture.

## Privacy check

Before the security review, and again right before every push, BranchValet looks for private data in what the push would publish. A push has two steps for it: **Privacy** asks about personal data, new images and files that it cannot read, as **Privacy [U]**. **Security** then asks about keys and credentials, as **Keys [U]**, before it looks at scripts, packages and CI files. It also checks every text it posts on GitHub: [new issues](docs/new-issues.md), agent reviews and test reports. There, everything it finds pauses as **Privacy [U]**. It works the same in every repository.

**It checks every commit that is not on GitHub yet**, not only the final result. A key that one commit adds and the next one deletes would still be published. Commit messages, commit authors and the PR summary are checked too.

| Data | What happens |
| --- | --- |
| Private keys, public keys and certificates, in any file and under any name | Pause. You accept each one on its own |
| Tokens, passwords, connection addresses with a password, `.env` files | Pause. You accept each one on its own |
| Email addresses, phone numbers, payment cards, IBAN and CBU accounts, CUIT/CUIL, DNI, passport and US social security numbers | Pause |
| Names and email addresses of people in the repository's history | Pause |
| Home folder paths, private IP addresses and internal host names | Pause, marked as low |
| New images. Agents [do not publish screenshots](docs/documentation-images.md#no-screenshots), so there should be few | Pause, because only you can tell what they show |
| New or changed documents, databases and archives | Pause, because their contents are not read |

**Decide with U.** Each row shows what was found, the file and line, and a masked preview. **a** accepts, **x** rejects, **A** accepts the rest except keys and credentials, **s** submits and **D** opens a discussion. An accepted value is allowed in that file. A new value, or the same one in another file, asks again. Rejected data goes back to the agent, which gets the place but not the value and has to rebuild its unpushed commits without it.

**See it before you decide.** Below a finding is the diff around it, with ⚑ on its line. It comes from the commit that has the data, so it also shows what a later commit deleted. **v** opens the whole diff. Every key, credential and personal value that was found stays masked. **e** shows the personal data of the selected finding until you move to another one. It never shows keys or credentials, and the value is not saved or sent to an agent. A file that is a secret as a whole, such as `.env`, is not shown.

**v** on a new image opens it in the terminal, with **←/→** for the other new images of the push. It needs Docker and the agent image, not a running agent. PNG, JPEG, WebP, GIF, BMP and TIFF can be shown. For an animation you see only the first frame, and the top line says so. It also says when the file records where a photo was taken.

**Issues, reviews and test reports** use the same screen, right before they are posted:

- A rejected value is replaced with `[removed]`. In a new issue you then read the draft and accept it again. A review or report is checked once more and posted.
- An accepted value counts for that text only.
- Nothing is posted while a decision is open, or if the check cannot run. It needs Docker and the Gitleaks image, also for issues you write yourself.
- A text that waits is kept in memory only. After a restart, creating the issue checks it again, and a review has to run again. The Issues console warns before it quits with a review waiting.

**A leaked key must be revoked.** If a key or credential was ever published or shared, removing it does not help. Revoke or replace it.

**Personal data that belongs in the project** can be allowed in `.branch-valet/privacy.json`:

```json
{
  "allow": [
    {"path": "AUTHORS", "type": "email", "reason": "Public credits"},
    {"path": "tests/fixtures/**", "type": ["email", "phone"], "reason": "Invented customers"}
  ]
}
```

- The types are `email`, `phone`, `id`, `card`, `bank`, `name`, `path`, `host`, `image` and `file`. `file` also covers new images. In a path, `*` matches within a folder and `**` across folders. Every entry needs a reason.
- Text on GitHub has no path. Use `github:issues`, `github:pulls` (PR summaries) or `github:reviews` (reviews and test reports) instead. File patterns such as `**` never cover it.
- Keys and credentials cannot be allowed here.
- Only the version in the base branch counts, and any change to the file pauses for you. An agent cannot loosen its own check.

Personal data already in the files of the base branch does not ask again, and neither do reserved examples such as `example.com` addresses or GitHub `noreply` addresses. A clean result means that no rule matched. Unusual formats, names of people who are not in the history and text inside images can be missed. Manual pushes, and issues or comments written on GitHub or with Claude Duet, are not checked. There is no step between them and GitHub, so [whoever creates the issue](docs/new-issues.md) is responsible for checking it, also when that is an agent. The [security architecture](docs/security-architecture.md#privacy-check) has the details.

## Push size

BranchValet measures what a push would send before the Privacy step and the tests, and again right before the push. It counts every commit that is not on GitHub yet, so a file that a later commit deletes still counts.

| Size | What happens |
| --- | --- |
| Up to 1 MiB | Nothing is shown |
| Over 1 MiB | The work goes on. **f** and **e** show the size and the largest new files |
| Over 50 MB, or a file over 100 MB | The work stops as "Push too large", with the largest files. Nothing is sent |

GitHub accepts [files of up to 100 MB and pushes of up to 2 GB](https://docs.github.com/en/repositories/creating-and-managing-repositories/repository-limits). The 50 MB limit is BranchValet's own, `LIMIT` in `src/push-size.mjs`. To continue, ask the agent in a discussion to rebuild its unpublished commits without the large files. A new commit that deletes them does not make the push smaller.

If GitHub answers a push with an HTTP error, the reason includes the size of the push. **HTTP 400 on a push over 1 MiB** usually means an old git: before 2.45 (and 2.39.4, 2.40.2, 2.41.1, 2.42.2, 2.43.4 and 2.44.1), git cuts these pushes short when it uses curl 8.7.0 or 8.7.1, as in some versions of macOS. The Issues console warns about it when it opens. Update git, for example with `brew upgrade git`.

## Shared resource scheduler

Press **J** in either dashboard to inspect running jobs, elapsed time, reservations and queue reasons across both tools. Use the wheel, **↑/↓** or **PgUp/PgDn** to scroll and **Esc** to return. Start both consoles with the same OS user, Docker engine and state directory. Restart both consoles after changing `resources` in the [personal settings](docs/settings.md#personal-settings).

The default admission budget is the smaller of 6144 MiB and Docker's reported RAM minus 1536 MiB. The scheduler counts every running Docker container, including unrelated services. It adds only the outstanding portion of each reservation. For example, a 1024 MiB job already using 700 MiB adds another 324 MiB to the measured baseline. The budget controls new admissions. Actual use can grow beyond estimates after a job starts. Docker's individual limits still apply.

| Job | Parallel slots | Estimated MiB per job |
| --- | ---: | ---: |
| Agent development turns: issue work, fixes, conflicts and discussions that can edit | 2 per agent | 1024 |
| Agent review turns: reviews, analysis of test results and read-only discussions | 2 per agent, for different PRs | 1024 |
| Drafting [new issues](docs/new-issues.md) | 2 total, independent of the rows above | 384 |
| Package resolution and installation | 1 | 640 |
| Privacy scan, OSV scan or npm audit | 1 | 1024 |
| Verification and PR tests | 2 | 1024 |
| Test browser with its app | 2 | 768 |
| Blender | 1 | 2304 |
| OSV database updater | 1 | 800 |

**Reviews and development have separate limits for each agent**, so a review never holds up an issue. An agent can have four turns at once, and both agents eight. Memory is the limit in practice: at 1024 MiB each, the default budget fits five or six turns, and fewer while tests, browsers or other containers run. The rest wait and start by themselves. A Blender render needs 2304 MiB, so with four or more turns running it can wait until one ends. To change the limits, set `review` and `development` in the [shared or personal settings](docs/settings.md).

The consoles apply the same limits before they start anything. There a job counts from its start to its end, including its checks, tests and push. With Auto Send on, each poll fills the free slots of an agent. Agents that work at the same time share one container with 4 CPUs and 6 GiB, and use up their [usage limit](#after-a-usage-limit) sooner.

Eligible requests run in arrival order within a class. A waiting provider or job class leaves other independent work eligible. Waiting for admission happens before the model or worker starts and does not consume verification repair attempts. Blender waits up to six minutes to leave time for rendering before the client's timeout. A job larger than the available VM budget fails with a configuration error. Check Docker availability if the dashboard cannot measure usage.

Both consoles share an owner-only registry at `~/.branch-valet/resources`. Setting `DISPATCH_STATE_DIR` changes the parent directory. Docker readings can be reused for four seconds. After a process exits unexpectedly, the scheduler checks named workers and marked provider processes before reclaiming their reservations. Unrelated interactive shells and manually started tools do not request slots. Their Docker RAM still counts.

Run `node tools/agent-sandbox/tests/scheduler-smoke.mjs` to test recovery using the local sandbox image. It starts a temporary offline container and leaves active provider sessions untouched.

## Docker cleanup

BranchValet removes the Docker resources it no longer needs. It is plain code that runs by itself while a console is open. No agent takes part.

| When | What goes away |
| --- | --- |
| A task ends, or you stop it | Its test browser, app, network and test volume |
| A test browser is not used for 10 minutes | The browser, its app and its network. The agent can open a new one |
| A PR is merged or closed | The agents' checkouts of the PR, and the sessions of its issue. After a PR that was closed without merging, the sessions go only if the issue is closed too |
| A console opens, and every 10 minutes | Temporary resources whose task has ended, for example because Docker did not answer when they were being closed. Also old images |

**What is never removed:** checkouts with work that was not pushed, sign-ins, downloaded dependencies, current images, and anything that BranchValet did not create. It recognizes its temporary resources by a label with its own state folder, and checks that no running task uses them. Resources created before this version have no label, so they stay.

**Old images** are earlier versions of the agent, proxy and test browser images, after a new build left them without a name. For OSV-Scanner and Gitleaks, BranchValet records what `branch-valet security-setup` downloads, and removes a replaced version after two days. An image that was already there is not recorded, because another project may have downloaded it, and it stays. BranchValet does not build or download the Blender image, so its old versions stay too. Docker itself refuses to remove an image that a container uses.

**The Docker build cache** is trimmed once a day, and only while no BranchValet job runs. Above 4 GB, it deletes what no build has used for 3 days, oldest first. Docker shares this cache between all your projects and does not say which part is whose, so your other projects can lose old cache too. The only effect is that a later build takes longer and downloads its packages again, which for the agent image can bring newer versions of Claude Code and Codex. Change `buildCache` in the [personal settings](docs/settings.md#personal-settings) for other values, or set `enabled` to `false`.

Run `branch-valet cleanup` to clean up at once, or `branch-valet cleanup --list` to see the containers, networks and volumes that it would remove. It also trims the build cache without waiting for the daily turn.

At most two test browsers run at once, for all agents and consoles. An agent that needs another one waits up to 90 seconds and is then told to try later. Change `browser` in the [personal settings](docs/settings.md#personal-settings) for another limit.

When Docker is slow to answer the check before a job, BranchValet asks again twice, with more time, for up to 60 seconds in total. Installing dependencies has a limit of 6 minutes.

## System failures

When a job fails because of Docker, the disk, memory, the processor or the connection, BranchValet looks for the cause and shows it on the issue and at the top of both lists. It only records and shows: nothing is paused, cleaned or stopped. Run `branch-valet system` to see how the computer is now and the last failures. See [System failures](docs/system-failures.md) for what counts, the limits and what is kept.

## How long agents take

BranchValet measures each agent turn and shows when it takes longer than normal. **It only measures and shows. It does not stop, restart or alert about a long turn.**

A turn goes from the moment the agent gets its slot until its process ends. Waiting for a slot does not count, and neither does the time that the computer sleeps. A repair after failed tests is a new turn. Work on issues, fixes and conflicts of a PR, and reviews of an issue's PR are measured. Discussions are not, and neither are drafts, tests and reviews started from the PR list, which have their own fixed limits.

The **normal duration** is what 9 of every 10 turns stayed within, among the last 50 finished ones, separately for each type of work and agent. It stays between 15 and 60 minutes. Until there are 10 finished turns, it is 45 minutes for development, 30 for fixes and conflicts, and 20 for reviews. These three values are guesses.

| You see | Meaning |
| --- | --- |
| `Long` in the row | From 1.2 times the normal duration |
| `Overdue` in the row | From 2 times the normal duration |
| `Agent turn 58 min · normal 45 min · Long · active 2 min ago` in the details | The agent is slow, but it works |
| `no progress for 25 min · probably waiting on …` in the details | From 1.2 times, nothing moved for half the normal duration, at least 10 and at most 30 minutes, in two checks in a row |
| `activity unknown` | Docker did not answer, the session file was not found, or nothing measures the turn now |
| `Waiting for 34 min · development limit` | The work has waited for a slot for more than 30 minutes |

Every 2 minutes BranchValet checks if the agent's session file grew or if its processes used at least 5 seconds of CPU. An agent that repeats the same failing step therefore looks active. The likely cause comes from the last step in the session file. Claude Code and Codex can change the format of that file, and then the cause is unknown.

The last 200 turns of each type of work and agent are in `~/.branch-valet/durations/turns.json`, only on this computer, with their duration, how they ended and their longest time without progress. A turn that you stop is not recorded. The values are under `turns` in the [personal settings](docs/settings.md#personal-settings). Restart the consoles after changing them.

## Usage of the agents

BranchValet records how much of each account is used and what each run used. It only records: nothing here changes which work starts or which agent does it. Press **u** in the Issues console to open a live page with charts in the browser. It needs no other terminal, and its server ends when you close the console. Without the console, `branch-valet usage` prints the last day, or the last seven with `branch-valet usage 7`, and opens the same page until you press **q**. Add `--text` for only the text.

What is left, the running work and a small ring of what the usage was for stay at the top of the page. Its tabs show a day hour by hour, the runs of that day, the last 30 days, the use by issue or PR, and where the usage went in up to 90 days. It follows the files of BranchValet and never asks GitHub or the accounts. Only this computer can open it. See the [usage page](docs/usage-page.md) for how fresh each part is and how it is built.

The records are in `~/.branch-valet/usage`, readable only by your user. They hold numbers, model names and the repository and number of the issue or PR, but no titles, prompts or answers. Monthly files are removed after about 13 months.

| File | What it has |
|---|---|
| `claude.json`, `codex.json`, `copilot.json` | The last reading of the account: percentage used and available in each usage window, and when it resets. For Copilot, also the credits of the month |
| `readings-2026-12.jsonl` | Every reading of that month |
| `runs-2026-12.jsonl` | One line per run: agent, model, level, type of work, issue or PR, start, end, result and tokens |

**Readings** come from Claude Code and Codex themselves, before a run, from the run itself or right after it, and every 15 minutes while the Issues console is open. Asking uses no tokens. An account has the windows of its plan, so their number can differ. If a reading fails, the file keeps the last one with its time in `readAt`.

**Tokens** are measured per run. **The percentage of a run is an estimate**: the rise between two readings, shared between the runs that were active by their tokens, where cached ones weigh less. A run never gets much more than its tokens usually cost on that account, so what you use yourself at the same time goes outside BranchValet. BranchValet learns that cost from the runs of the week before and after, and needs a few of them first. It also uses it for the last minutes of a window that was reset during a run. Accounts report whole percentages or tenths, sometimes a little late, so a short run can show nothing. Use while no run was active, such as your own chats, also appears as outside BranchValet. Discussions run in the terminal and are recorded without tokens, so they get no percentage. A run that was stopped can miss tokens and shows `≥`.

**Copilot** works on GitHub, so it has no tokens, only the credits of its month, which starts at midnight UTC on the first. The Issues console reads them every hour and around each review, with the sign-in that `gh` already has. No token is saved and no model is called. GitHub has no documented way to read this, so BranchValet asks the same address as Copilot's own tools. If GitHub changes it, the last reading stays with its time. Set `copilotMinutes` to `0` to turn it off. Each review is recorded from its request to its arrival, also when you asked for it on GitHub, and its credits are estimated from the rise around it. Work of the Copilot cloud agent is not recorded, and its credits appear as outside BranchValet.

The time between readings and the weights of the Codex models are under `usage` in the [personal settings](docs/settings.md#personal-settings). Runs are measured by a program in the agent image, so restart both agent containers after an update. Until then runs are recorded without tokens. The formats were checked with Claude Code 2.1.358 and Codex 0.180.0.

## Data for a dashboard

BranchValet keeps a permanent history of the work on each repository and writes it, with the state of issues and PRs, to `~/.branch-valet/export/dashboard.json`. Another project can read that file to show it. The Issues console updates it while it is open, and `branch-valet export` rebuilds it at any time. It holds issue titles but no code, prompts or output, and stays on this computer. See the [format and its limits](docs/dashboard-export.md).

## Offline dependency scanning

The [first-time screen](docs/first-run.md) prepares this, or run `branch-valet security-setup`. Both consoles use the same [OSV-Scanner](https://google.github.io/osv-scanner/) v2.8.0 image pinned by digest. Re-run setup after upgrading the scanner. No local scanner binary is needed.

- The updater retrieves the public npm advisory archive with no project mounts. An offline scan of a known vulnerable fixture validates the new snapshot before activation. Keep enough disk space for the download and previous snapshots. The current download is about 215 MiB.
- Snapshots live in `~/.branch-valet/osv`. Set `DISPATCH_OSV_DIR` to an absolute Docker-accessible directory to override it. Both consoles check for expired snapshots at startup and hourly while running. No background service runs when both are closed. Dependency checks also refresh on demand. Use `branch-valet security-update` for an immediate refresh.
- Mandatory OSV scans use a disposable container with networking disabled and two read-only inputs, the lockfile and the npm advisory archive. A missing, stale or incomplete database cannot produce a passing result. A failed refresh retains the previous snapshot for diagnosis.
- In the [personal settings](docs/settings.md#personal-settings), `databaseRefreshHours` and `cacheHours` default to 24. The separate networked npm audit is enabled and optional. Set `npmAudit.required` to true to stop on an audit outage. Set both audit flags to false to avoid sending package metadata to the npm advisory service. Registry access is still needed to resolve and install packages.
- New or changed high, critical and unscored risks pause implementation for **U** review. Known malicious packages always require a decision, including when present in the base. Low and medium findings appear in the flow view. Packages that you just approved go back to the agent first: it gets the problems and the fixed versions, you approve the new list, and the check runs again. That happens at most twice. You decide when the same problems remain, or at once for malicious packages. An optional npm audit outage produces a warning with a five-minute maximum cache lifetime. Standalone PR tests stop on blocking findings in the base lockfile and report them in the test error. They have no approval override.

Changes to either manifest, including transitive versions and integrity values, the active database revision, scanner digest, enabled npm image, rules and policy invalidate cached scans. Risk acceptance is separate from scan reuse. Updating the database without changing the risk for the same lockfile does not repeat an approval prompt.


### Reading the dependency comparison

Open the flow with **f** in either console to see the security summary. **U** shows the outstanding decisions for a paused task. Use the arrow keys or Page Up and Page Down to inspect all the details. Findings include affected versions, advisory IDs, severity, available CVSS scores, direct or transitive scope, parent dependencies, reported fix versions and scanner sources.

| Result | Meaning |
| --- | --- |
| New | The candidate introduced a package advisory absent from the base scan. |
| Changed | The advisory still affects another version, integrity changed, risk increased or a development dependency entered runtime use. |
| Existing | The base already has the same affected package and version. It stays visible without triggering routine rework. |
| Resolved | The base finding is absent from the candidate, including after dependency removal. |
| Unconfirmed | A registry audit outage prevents confirming removal of an npm finding. |

The dispatcher uses one offline OSV snapshot for the comparison. It scans identical manifests once. The optional npm service is live and has no snapshot guarantee. Unrelated lockfile edits trigger rescanning without revoking accepted decisions for identical risks. A reported fix version is advisory information. Check compatibility and rerun verification after upgrading.

## Uninstall

```sh
npm uninstall -g branch-valet
```

This removes the program and keeps your data. **Before you delete the data, publish or discard unfinished work**, because these hold commits that were never pushed:

- `~/.branch-valet`: settings, records, logs and private copies of the repositories.
- The Docker containers, volumes, images and networks whose names start with `branch-valet`. The volumes also hold the sign-ins.

The labels stay in your repositories on GitHub.

## License

BranchValet is available under the [MIT license](LICENSE). The seccomp profile of the test browser comes from Playwright and that of the Codex container from Docker, both under the Apache License 2.0. See [third-party notices](THIRD_PARTY_NOTICES.md).
