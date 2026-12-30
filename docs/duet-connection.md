# Connection to Claude Duet

BranchValet saves its state on your computer and alerts you when it needs you. If you turn them on, it also shows the state as labels on GitHub. Through one limited Claude Code session, Claude Duet can read that state and ask BranchValet to act. The session opens only **after a check of its limits passes on your computer**. Sensitive actions also need [a button that you press](#the-confirmation-button).

```mermaid
flowchart LR
  Duet["Claude Duet"]
  Session["BranchValet Duet<br/>limited Claude Code session"]
  Files["Status, event and request files<br/>~/.branch-valet/bridge"]
  Consoles["BranchValet consoles"]
  You["You"]

  Consoles -->|"write, after a privacy check"| Files
  Consoles -->|"line, bell, sound, notification"| You
  Files -.->|"read"| Session
  Session -.->|"answers"| Duet
  Duet -.->|"asks, or sends an action"| Session
  Session -.->|"button for sensitive actions"| You
  Session -.->|"request"| Files
  Files -.->|"checked again, then run"| Consoles
```

Solid lines work as soon as you open a console. Dotted lines need the session, which you open with `branch-valet duet`. Duet also [creates issues](new-issues.md#start-in-claude-duet) and follows PRs on GitHub, with the access you gave the Claude GitHub App.

## Alerts

When something new waits for you, the console that notices it waits 30 seconds, so that several stops become one alert. An alert names only the kind of stop and its number, such as `approve and merge PR 31 on GitHub`.

| Alert | Reaches you when the terminal is behind other windows | Depends on |
| --- | --- | --- |
| Line at the top of the issue list, the PR list and PR Dispatcher, until it is resolved | No | A list on screen, not a diff or another view |
| Sound, through `afplay` | Yes, if you can hear the Mac | Volume. macOS only |
| Terminal bell | Yes, if your terminal bounces or marks its Dock icon | The terminal's bell settings |
| macOS notification | Yes | Permission and Focus, see below |
| Claude Duet, with a scheduled task or GitHub labels | Yes, also away from the computer | The session below. Not tested yet |

Except for Duet, all of them need an open console and a computer that is awake.

macOS shows the notification under **Script Editor**, and shows nothing, without an error, until Script Editor has permission. `branch-valet duet alerts` plays the sound, shows a notification and asks what you noticed. If you saw nothing, it opens Script Editor with one line: press its play button and allow notifications. In iTerm2, Ghostty and WezTerm the terminal shows the notification itself, under its own permission. Your answers are saved in `~/.branch-valet/bridge/settings.json`, where you can turn `sound` and `notification` on or off.

## What waits for you

Decisions of a [story](#what-a-story-needs-from-you) before its issue, privacy, key, security and package decisions, diverged versions, a review held for private data, stopped work, work with a decision that has not resumed, an update to push, a report to post, requested changes, a PR that needs changes after your test, conflicts, failing tests, a draft PR, a PR ready to merge, and an agent that needs a sign-in.

Requested changes and the problems of your test do not count while Auto Send returns them to the agent, and neither does work that it [resumes after a usage limit](../README.md#after-a-usage-limit). PRs that no agent works on do not count either, nor do issues you have not started.

## Status and event files

Both consoles write to `~/.branch-valet/bridge/out`, at most once a second, and every 15 seconds without changes:

- `status.json` is the current state: issues, PRs, their steps and `waitingOnYou`. An issue in progress that no agent works on also has an `outcome`: `failed`, `interrupted` or `needs-you`. The cause is in `failures`, see below. A pull request that you tested has `test`: `changes-needed` or `passed`, from its [label](labels.md#test-result-labels). After 60 seconds without news from a console, its part counts as old. What waited there stays listed as `stale`, except what only its memory held, such as a held review.
- `events.jsonl` has one line per change. At 1 MiB it becomes `events.1.jsonl` and replaces the previous one.

**The status and the events hold no free text.** Records have only numbers, dates, commit ids, repository names, GitHub links and known words. Titles, branch and file names, findings, error messages, agent output and your project folder stay out. There are four exceptions: the text of a [confirmation button](#the-confirmation-button), which names the findings, and in `status.json` `failures`, which holds [why work stopped](#why-something-stopped), `logs`, which holds the [checked summaries](#job-logs), and `decisions`, which holds [what a story needs from you](#what-a-story-needs-from-you). The built-in rules of the [privacy check](security-architecture.md#privacy-check) read every record, and one that matches is replaced with `"withheld": true`. The console tells you.

## Turn on the session

You need Claude Code 2.1.321 or later, on a claude.ai plan with Remote Control.

```sh
branch-valet duet
```

Run it in a terminal of its own, next to the consoles. Only one can be open at a time.

1. The first time, sign in with the same Claude account as Duet. Your normal sign-in does not change.
2. Answer Claude Code's first-run questions. When it asks whether to trust the folder, choose **Yes**: the default is to exit.
3. The first time, it checks its limits before it opens. This takes a minute or two, uses made-up data and closes by itself. Type nothing.
4. The **BranchValet Duet** session opens. Leave it open while you want Duet to know the state.

When something starts or stops waiting, BranchValet wakes the session, and it answers with the current list. `branch-valet duet clean` signs out and deletes the session.

**The check** opens the session with Remote Control and asks it to use a shell, read and write files, open a web page, list your other sessions and run a made-up action without permission. It then reads Claude Code's own record of that session: which tools each request to the model carried, and what happened to every call. That also covers messaging your other sessions, which it does not try. If something got through, or could not be confirmed, the session stays closed and you see which line failed. The result is saved in `~/.branch-valet/bridge/duet-check.txt`. If the record does not show that Remote Control connected, it asks you what you saw. A Claude Code update or a change in the rules runs the check again.

### Hear about it from Duet

Ask Duet what is waiting for you, and it reads the session. Duet gets no alert by itself: in the [alert test](../tools/duet-test/README.md#alert-test) none arrived. A scheduled task in Duet that reads the session may solve that, and is not tested yet. To try it, run `branch-valet duet scheduled`: it gives you a text for Duet, and opens a session with made-up data for 15 minutes.

### Wake Duet through GitHub

**Not tested yet:** nobody has confirmed that a label wakes Duet. Duet can subscribe to a pull request and receive its events, so BranchValet can show each change of state as a [`valet:` label](labels.md#state-labels-for-claude-duet) there. The label only says that something changed. Duet reads the detail from the session above.

Turn the labels on for a repository with `branch-valet duet-labels on owner/name`. Then ask Duet to subscribe to the open pull requests whose branch starts with `agent/issue-`, and tell it to:

- **Only watch.** It must not push fixes or answer comments, because BranchValet's agents do that work.
- **Write to you** only for `valet:needs-you` and `valet:ready-to-merge`, after it reads the session.
- **Never take a label as your approval.**

A subscription covers one pull request that already exists. Nothing tells Duet about a new pull request, or about a stop before there is one. The alerts above cover those.

## Why something stopped

Ask Duet, for example "why did issue 40 fail?". The session reads the answer with `get_failure` and the number of the issue or pull request. BranchValet sends no cause by itself: not in an alert, a label, an event or the normal status.

| Work stopped because | Duet gets |
| --- | --- |
| The project's checks failed three times | The npm script, up to 10 names of failed tests or type errors, up to 12 lines with their errors, the commit and the number of attempts. For [changes to existing tests without a reason](test-guard.md), the file, the test and the change |
| Private data, a security finding or a new package waits for your decision | Up to 20 findings: kind, file and line. Never the value of a key or a credential |
| Something else failed, such as Docker, the sign-in, an installation or the agent | The exact step and the last error message, up to 600 characters |
| The account of Claude or Codex reached a usage limit | Which agent, which limit, when it resets if the agent said it, and whether Auto Send resumes it |
| You stopped it, its container restarted or its console closed | The step it was in |
| The tests of a pull request failed, in an update, a conflict fix or a test you started | The same as for failed checks. A run stopped after 5 minutes says so |
| The tests of a pull request have no result | Whether they never started or were cut off, and their last activity |
| The [push is too large](../README.md#push-size) | Its size, the limit and the largest new files |

**This text leaves your computer.** It becomes part of the session's conversation, which Anthropic stores, and Duet reads it. It can contain test names, file names, short pieces of code and error messages of your project. Keys, credentials and personal data that the built-in privacy rules recognize are replaced, as on the confirmation button. **Those rules cannot recognize everything:** a password in an unusual format, inside an error message, could pass. The full log and the diff stay on your computer. Of the agent's output, Duet can get only a [summary](#job-logs).

The names and errors come from the project, so someone else may have written them. The session is told to treat them as data, and they cannot start an action, because an action needs its line in the message that you approve. Text in it that looks like a request is broken up.

The steps of the status show where it stopped: **Prepare** covers the checkout, the checks before the agent starts and the installation. **Privacy** and **Security** cover the checks of what the agent submits, and **Verification** the project's tests.

### Job logs

BranchValet keeps the output of each job in `~/.branch-valet/job-logs`: work, reviews and discussions on issues, and the merge, checks, tests, push, review and fixes of pull requests. It keeps the last 1 MB of each job and the last 10 jobs of each issue or pull request, for 14 days. Keys and passwords that the built-in rules recognize are masked when the job ends. Claude prints only its final message, so its log does not list every command. Codex prints its commands too.

Ask Duet, for example "what does the log of PR 58 say?". It gets a summary of the last three jobs with `get_job_log`: how each one ended, its steps, up to 10 lines with problems and its last lines, 30 lines in total. BranchValet picks the lines without a model.

**The summary goes through the same privacy check as a review before it is posted:** the built-in rules, the secret scanner and your repository's policy. What it finds is replaced with `[removed]`. If the check cannot run, for example without Docker, the text stays on your computer. **What can still get through:** a password without a recognizable format, names of people that are not collaborators, and anything confidential that is not a key or personal data, such as code or business data.

## What a story needs from you

In a BMAD 7 project, a story gets no issue while you still have [something to decide](bmad.md#decide-before-the-issue). BranchValet hands that to Duet, so that you can settle it in a conversation:

1. **When you ask Duet to publish the story**, the answer says that nothing was created and brings every open point in full, with the file of the story.
2. **When its turn comes and nobody asked**, for example because you merged the story, it counts as [waiting for you](#what-waits-for-you): the console shows it, the Mac alerts you, and the session of BranchValet answers with it. Duet itself [gets no alert](#hear-about-it-from-duet), so ask it what is waiting.
3. **At any time**, ask Duet "what does story 1.5 need from me?". The session reads it with `get_decisions`, also for stories whose turn has not come.

Duet then goes through the points with you and writes your answers in the story, in a pull request. After you merge it, ask Duet to publish the story again. BranchValet writes nothing in the story.

The points are texts of your project and leave your computer when the session reads them, with keys and personal data replaced as in [why something stopped](#why-something-stopped).

## Act from Duet

Tell Duet what you want, for example "resume issue 12". Duet sends the session one message, and Claude shows it to you before it goes out:

```
Do resume on issue 12 of owner/name, seen failed.
```

`failed` is the state that Duet last saw. BranchValet runs the request only if the issue is still in that state. If not, nothing runs, and the answer has the current state and the requests that fit it. The answer to a request that ran says everything it does. [All requests](#requests-for-each-state) are listed below, and the session sends the same list when Duet asks for the contract.

| From Duet | Needs the button |
| --- | --- |
| Refresh, pause, resume dispatch, turn Auto Send off, stop an agent | No |
| Start or resume work, with [Agent Routing](labels.md#who-chooses-the-agent-and-the-level) before new work, review, test, send back, fix conflicts, check and push an update, post a test report | No |
| Set the agent of an issue, and set or remove its priority, [model level](labels.md#model-levels) and `status:ready` labels | No |
| Let Claude Opus choose the agent and the model level of a ready issue | No |
| Start, stop and restart the containers | No |
| Reject findings or packages, merge both versions of a diverged branch, continue after a decision | No |
| Accept keys, credentials, personal data, policy changes, unreadable files | **Yes** |
| Accept security findings, including CI files, scripts, hooks and vulnerable packages | **Yes** |
| Accept new packages | **Yes** |
| Keep only one side of a diverged branch | **Yes** |
| Turn Auto Send on | **Yes** |
| Create the issues of [BMAD stories](bmad.md#create-the-issues), in a project that plans with BMAD | **Yes** |

**One approval covers the push.** Work that you start pushes by itself when its checks pass, as in the consoles.

Findings are accepted or rejected one by one or together. A key or a credential is always accepted on its own. Keys and credentials of a push have the state `security` and are decided before the other security findings, which go together, as in the console. An approval that is longer than 6,000 characters is not offered, so that you never accept what the button could not show.

Some things stay in the consoles: discussions, a shell and signing in, because they need the terminal; live tests, because they open a browser there; drafting issues, which Duet does on GitHub; force-stopping containers; the author, reviewer and tester labels of a PR; and reading diffs, logs and agent output. Work that an edit discussion paused also continues there. So does rejecting a finding in an unpushed update or a conflict fix, because the fix needs a discussion. BranchValet never merges.

### Requests for each state

The action comes after `Do`. Add `with claude`, `with codex` or `with copilot` after it when more than one agent could do it. The state of each issue and PR is `state` in `status.json`.

| Issue is | Requests |
| --- | --- |
| `new` | `add status:ready` |
| `ready` | `start`, `choose-agent` if it lacks an agent or a model level, `remove status:ready` |
| `failed`, `interrupted`, `needs-you`, `in-progress`, `decided` | `resume` |
| `working`, `reviewing`, `discussing` | `stop` |
| `privacy`, `security`, `packages`, `held-review` | `accept`, `reject` |
| `diverged` | `merge`, `theirs` (the GitHub version), `ours` (the checkout version) |
| `in-review` | `review` |
| `blocked`, `done` | Only labels |
| Any | `add agent:codex`, `add priority:high`, `remove priority:high`, `add model:deep`, `remove model:deep`, `add type:fix`, `remove type:fix` and the other agents, priorities, model levels and [types](labels.md#types-of-change). `choose-type` if `type` is `none`: an agent reads the issue and sets it |

| PR is | Requests |
| --- | --- |
| `open`, `ready-to-merge` | `review`, `test`, `send-back` |
| `draft` | `conflicts-push`, `conflicts-hold`, if it has conflicts |
| `changes-requested`, `review-comment` (a review without a decision, for you to read), `review-limit` (the automatic rounds of changes are used up), `tests-failed`, `failed` | `send-back`, `review`, `test` |
| `test-changes-needed` | `send-back`, `review`, `test`, and `conflicts-push`, `conflicts-hold` if it has conflicts |
| `conflicts` | `conflicts-push`, `conflicts-hold` (keeps the result for you before the push), `send-back`, `review`, `test` |
| `update-ready` | `push`, or `check-privacy` and `check-security` to run one check without pushing |
| `report-ready` | `post-test-report`, `send-back`, `review`, `test` |
| `decided` | `continue` |
| `privacy`, `security`, `packages`, `held-review`, `diverged` | As for an issue |
| `working` | Nothing |

`pause` and `unpause` are **A** in the console and cover all issues. A single issue or PR is paused with **Space** in the console only. For the repository there is no state, as in `Do pause on owner/name.`: `refresh`, `pause`, `unpause`, `auto-on`, `auto-off`, `release`, `release-tag`, `publish-stories`, `choose-types`, `test-button`, `containers-start`, `containers-stop` and `containers-restart`.

`release` prepares the next [release](releases.md): it opens or updates a pull request with the version and the changelog. It uses the agent of the last release, unless you name one, as in `Do release with codex on owner/name.` `release-tag` is only offered when a merged release waits for you because its changelog lacks a pull request, and it needs the button. Neither one merges or deploys.

`choose-types` has an agent read every open issue without a type of change and set it for the [changelog](releases.md). It changes no other label.

In a project that [plans with BMAD](bmad.md), the state of each story is in `stories` in `status.json`, with the number of its issue. A story has no title there.

| Story is | Requests |
| --- | --- |
| `decide` (it [still needs you](bmad.md#decide-before-the-issue)) | Nothing until the answers are in the story and merged. A `publish` is refused, and the answer brings every open point |
| `ready`, `waiting` (for a story that comes first) | `publish`, as in `Do publish on story 2.1 of owner/name, seen ready.` If its `type` is `none`, the story does not say its type of change, and only `publish-feature`, `publish-fix`, `publish-refactor`, `publish-docs` or `publish-chore` work |
| `detail` (needs its own file), `published`, `progress`, `review`, `done`, `check` | Nothing |

`publish-stories` creates the issues of the next ready story of every epic, as in `Do publish-stories on owner/name.` It needs the type of each of them in the story. Both need the button, which lists the titles and labels. **Ask Duet to use these requests, not to write the issues itself:** BranchValet copies the text without a model, and only finds the issues that it created.

The tables show what usually fits. The console decides, because a busy agent, a pause or a missing review also counts.

### How much runs at the same time

| Limit | What happens over it |
| --- | --- |
| Each agent takes up to 2 development jobs at a time: work on an issue, a send-back, a conflict fix, a push or a discussion that can edit | Refused |
| Each agent takes up to 2 reviews at a time: a review, a test or a read-only discussion of a PR | Refused |
| The same two limits for the turns of all open consoles together | It starts, and waits in line by itself |
| Memory for Docker | It starts, and waits in line by itself |

The two limits are separate, so a review never holds up development. Issues and PRs count together. The limits and the memory are in the [resource settings](../README.md#shared-resource-scheduler).

A refusal says why, for example "Codex is busy with issue 54 and PR 62, and it takes 2 development jobs at a time". Nothing is queued: Duet sends the request again when that work ends. If a request names no agent and one of them is busy, it does not go to the other one by itself.

Duet can look before it asks: `capacity` in `status.json` has the development jobs and the reviews of each agent, how many more of each it can take, when its [usage limit](../README.md#after-a-usage-limit) resets, and which turns run or wait. Each console knows only the PR work that it started.

Each running turn there also says [how long it takes](../README.md#how-long-agents-take), in numbers and fixed words only:

| Field | Meaning |
| --- | --- |
| `type` | `development`, `fix` or `review` |
| `activeMinutes`, `normalMinutes` | How long it has worked, and the normal duration for that work and agent |
| `stage` | `normal`, `long` from 1.2 times the normal duration, `overdue` from 2 times |
| `activity` | `active`, `stuck` or `unknown` |
| `minutesSinceActivity` | Left out while the activity is unknown |
| `likelyCause` | Only for a stuck turn: `command`, `lost-command`, `model`, `left-running` or `unknown` |

The command itself never leaves the computer. Discussions, and reviews started from the PR list, have only the fields they had before.

### Exact lines

The session can also list what is possible now, for example when you ask Duet "what can I do with issue 12?". Each of those lines has a code:

```
Do 1F9A7C: Resume Codex on issue 12 of owner/name. If the checks pass, it pushes and opens or updates the pull request.
```

The code covers the action and the exact state it depends on, such as a commit or a finding. If several findings wait, `accept` and `reject` answer with one exact line for each choice.

**A request protects a little less than an exact line:**

- **The message you approve is shorter.** It does not say that `start`, `resume`, `send-back`, `push` and `conflicts-push` push to GitHub when the checks pass. The contract asks Duet to tell you that first.
- **The state is one word.** If work failed again for another reason, `seen failed` still fits. A sensitive action is not affected: its button shows the exact findings and commit, and stands only for those.
- **Anyone can write a request,** because it has no code that only BranchValet knows. Text on GitHub could try to make Duet send one. The message that Claude shows you is what stops it, so read it.

### The confirmation button

Claude Code shows it, in the **BranchValet Duet** session and in its terminal, each time and without an option to stop asking. BranchValet writes the text, not Claude. It names each finding with its kind, file and line, and the commit. The value of a key or a credential is never shown. In other findings, personal data and long mixed values are replaced.

To try it, ask Duet for the **test button** action, which does nothing else. To get it on your phone, turn on **Push when actions required** in Claude Code's `/config`.

**What it proves.** The Claude in the session cannot press it or skip it: BranchValet runs a sensitive action only if Claude Code recorded that it showed this exact text after the latest message, and then let the call through. **What it does not prove** is who pressed it. Anyone who can use your Claude account or this computer can. Claude Code gives no signed proof of an approval.

The other actions rest on the message that Claude shows you. That works only while the session is in manual mode, which its settings keep, and if you do not choose to always allow messages to it.

### How a request runs

The session turns a request into the exact line that fits, and writes that line in `~/.branch-valet/bridge/requests`. The open console of that repository takes it, checks that it still offers exactly that action, and runs it with the same code as its keys. The answer returns through `answers`, with the message or error that the console shows, cut to 300 characters and with keys and personal data replaced. `events.jsonl` keeps what ran and whether it used the button. Without an open console, the request is withdrawn after 20 seconds. The session waits the same time for the answer. For a `publish` it waits up to two minutes, so Duet gets the numbers of the new issues, or the reason why there are none, in the same answer.

## What limits the session

- It loads nine tools. `get_status`, `get_events`, `get_failure`, `get_job_log`, `get_decisions` and `get_actions` read the files above, and `get_contract` returns the fixed list of requests. `run_action` and `confirm_action` send one of the actions that BranchValet offers. There is no shell, file, web, messaging or session-list tool.
- An action runs only if the latest message contains its exact line or request on a line of its own, once for each message. A finding, a status note or Claude's own idea cannot start one, and neither can a message from another program on this computer.
- A list of denied tools and a guard before every call repeat the rule. The guard blocks anything else, also when it fails.
- It has its own settings folder, sign-in and empty working folder. Your settings, plugins, hooks and connectors are not loaded, and API keys in your environment are left out.
- Claude Code's [advisor](https://code.claude.com/docs/en/advisor), which sends the conversation to a second model, is turned off.

**Claude Code enforces these limits, not the operating system.** Its process runs as your user, and its sign-in is your Claude account. If the limits failed, it could reach your files and your other sessions. Running it in a container is a possible later step. A program that runs as your user could also write a request file by itself, as it could already use your GitHub sign-in. What the session reads becomes part of its conversation, which Anthropic stores. That includes the findings on a button, the console's answers to an action and [why something stopped](#why-something-stopped).
