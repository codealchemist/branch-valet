# Connection to Claude Duet

**Status: planned, not built.** Today GitHub is the only link between BranchValet and Claude Duet. This page separates what works now from the design, which can still change.

## What works today

- Duet [creates issues](new-issues.md#start-in-claude-duet) on GitHub, and can add the [labels](labels.md) that start work.
- Duet can follow issues and PRs on GitHub, with the access you gave the Claude GitHub App.
- Duet does not see what happens only in the consoles: running jobs, held work, and privacy, security or package decisions. Look at those in the consoles.

A [small test](../tools/duet-test/README.md) checks the way in. It uses made-up data and is not part of BranchValet. So far it showed that Duet can find a named Claude Code session on your computer, message it and read its status. The session could not see the Duet chat, and Duet received no alert when the session's status changed.

## What is planned

```mermaid
flowchart LR
  Duet["Claude Duet"]
  Session["BranchValet Duet<br/>fixed Claude Code session"]
  Files["Status file"]
  Consoles["BranchValet consoles"]

  Duet -.->|"asks, or a scheduled check"| Session
  Session -.->|"replies with the status"| Duet
  Session -.->|"reads"| Files
  Consoles -.->|"write"| Files
```

- **Duet asks, BranchValet does not push.** You ask Duet, or a scheduled Duet check does. Duet then messages one fixed session, named **BranchValet Duet**, and reads its reply.
- **The reply is the current state:** issues in progress, open PRs, and whether something waits for you, such as a privacy decision. Private values, error messages and agent output stay out of it.
- **The session can use only BranchValet's own tools.** It gets no shell, files, web, GitHub token or access to your other Claude sessions.
- **Commands** would come from a short, closed list that BranchValet checks.

## Not decided

**Whether a decision can travel through Duet is open.** A message from Duet reaches the session looking like your own, so BranchValet could not tell your approval from Duet's. Until that is settled, privacy, security and package decisions are made in the consoles.

BranchValet never merges, with or without this connection. You decide when to merge.
