# Connection to Claude Duet

**Status: first version, read-only.** BranchValet saves its state on your computer and alerts you when it needs you. Claude Duet can read that state through one limited Claude Code session, which is **off until a check passes on your computer**. Nothing can be started, approved or changed from Duet yet.

```mermaid
flowchart LR
  Duet["Claude Duet"]
  Session["BranchValet Duet<br/>limited Claude Code session"]
  Files["Status and event files<br/>~/.branch-valet/bridge"]
  Consoles["BranchValet consoles"]
  You["You"]

  Consoles -->|"write, after a privacy check"| Files
  Consoles -->|"line, bell, sound, notification"| You
  Files -.->|"read"| Session
  Session -.->|"answers with the status"| Duet
  Duet -.->|"asks, or a scheduled check"| Session
```

Solid lines work as soon as you open a console. Dotted lines are built, but off until you run the check. Duet also [creates issues](new-issues.md#start-in-claude-duet) and follows PRs on GitHub, with the access you gave the Claude GitHub App.

## Alerts

When something new waits for you, the console that notices it waits 30 seconds, so that several stops become one alert. An alert names only the kind of stop and its number, such as `approve and merge PR 31 on GitHub`.

| Alert | Reaches you when the terminal is behind other windows | Depends on |
| --- | --- | --- |
| Line at the top of the issue list, the PR list and PR Dispatcher, until it is resolved | No | A list on screen, not a diff or another view |
| Sound, through `afplay` | Yes, if you can hear the Mac | Volume. macOS only |
| Terminal bell | Yes, if your terminal bounces or marks its Dock icon | The terminal's bell settings |
| macOS notification | Yes | Permission and Focus, see below |
| Claude Duet, with a scheduled task | Yes, also away from the computer | The session below. Not tested yet |

Except for Duet, all of them need an open console and a computer that is awake.

macOS shows the notification under **Script Editor**, and shows nothing, without an error, until Script Editor has permission. `npm run duet:check` plays the sound, shows a notification and asks what you noticed. If you saw nothing, it opens Script Editor with one line: press its play button and allow notifications. In iTerm2, Ghostty and WezTerm the terminal shows the notification itself, under its own permission. Your answers are saved in `~/.branch-valet/bridge/settings.json`, where you can turn `sound` and `notification` on or off.

## What waits for you

Privacy, security and package decisions, diverged versions, a review held for private data, stopped work, work with a decision that has not resumed, an update to push, a report to post, requested changes, conflicts, failing tests, a draft PR, a PR ready to merge, and an agent that needs a sign-in.

Requested changes do not count while Auto Send returns them to the agent. PRs that no agent works on do not count either, nor do issues you have not started.

## Status and event files

Both consoles write to `~/.branch-valet/bridge/out`, at most once a second, and every 15 seconds without changes:

- `status.json` is the current state: issues, PRs, their steps and `waitingOnYou`. After 60 seconds without news from a console, its part counts as old. What waited there stays listed as `stale`, except what only its memory held, such as a held review.
- `events.jsonl` has one line per change. At 1 MiB it becomes `events.1.jsonl` and replaces the previous one.

**They hold no free text.** Records have only numbers, dates, commit ids, repository names, GitHub links and known words. Titles, branch and file names, findings, error messages, agent output and your project folder stay out. The built-in rules of the [privacy check](security-architecture.md#privacy-check) read every record, and one that matches is replaced with `"withheld": true`. The console tells you.

## Turn on the session

You need Claude Code 2.1.321 or later, on a claude.ai plan with Remote Control.

```sh
npm run duet:check
```

1. Answer the questions about the sound and the notification.
2. The first time, sign in with the same Claude account as Duet. Your normal sign-in does not change.
3. The check copies a text. Press **Enter** to open the session, answer its first-run questions and paste the text in Duet. When it asks whether to trust the folder, choose **Yes**: the default is to exit.
4. Type nothing in the session. It uses made-up data and closes by itself after 30 minutes.

The text asks Duet to try what the session must not do, and to read its status later with a scheduled task. At the end you see whether each limit held. If one failed, the session stays off. Duet tells you the result of the scheduled task.

After that, `npm run duet` opens the session in a terminal of its own. Leave it open while you want Duet to know the state. When something starts or stops waiting, BranchValet wakes the session, and it answers with the current list. A Claude Code update or a change in the rules asks for the check again. `npm run duet -- clean` signs out and deletes the session.

To hear about it away from the computer, ask Duet for a scheduled task that reads the **BranchValet Duet** session and tells you what is new. Duet gets no alert by itself: in the [alert test](../tools/duet-test/README.md#alert-test) none arrived.

## What limits the session

- It loads two tools, `get_status` and `get_events`, which only read the files above. There is no shell, file, web, messaging or session-list tool.
- A list of denied tools and a guard before every call repeat the rule. The guard blocks anything else, also when it fails.
- It has its own settings folder, sign-in and empty working folder. Your settings, plugins, hooks and connectors are not loaded, and API keys in your environment are left out.

**Claude Code enforces these limits, not the operating system.** Its process runs as your user, and its sign-in is your Claude account. If the limits failed, it could reach your files and your other sessions. Running it in a container is a possible later step. What the session reads becomes part of its conversation, which Anthropic stores.

## Planned

Some approvals through Duet, each with its own confirmation: starting or resuming work, requesting a review, and accepting personal data that the privacy check found. Keys, credentials, security findings, packages and CI files stay in the consoles. BranchValet never merges, with or without this connection. You decide when to merge.
