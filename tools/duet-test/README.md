# Duet connection test

Sends one harmless message from this computer to your Claude Duet chat. It answers one question: can BranchValet reach Duet?

```sh
node tools/duet-test/send.mjs
```

You need Claude Code 2.1.321 or later, on a claude.ai plan with Remote Control.

1. The first time, it opens the browser. Sign in with the same Claude account as Duet.
2. Answer the first-run questions. When it asks whether to trust the test folder, choose **Yes, I trust this folder**: the default is to exit. If it asks to enable Remote Control, say yes.
3. Claude lists your sessions and asks before it sends. Check that the recipient is your Duet chat, then choose **1. Yes**. If it is any other session, choose **No**.
4. Type `/exit` to finish.

**It worked if** your Duet chat shows: `Test from BranchValet: the connection works. No action needed.`

If no session beyond this computer is listed, wait a few seconds and type `again`. If Duet is still not listed, leave the session open and try the other direction. In Duet, write: `Send a message to my branchvalet-duet-test session that says hello`.

The session can only list your Claude sessions and send that fixed text. It runs in `~/.branchvalet-duet-test`, with its own sign-in, and reads and changes nothing in this repository.

## Alert test

Checks whether the Claude app tells Duet when a BranchValet session needs you:

```sh
node tools/duet-test/alerts.mjs
```

It opens a session called **BranchValet Duet**, shows four made-up statuses, one every 2 minutes, and closes by itself after about 8 minutes. Type nothing in it, and ask Duet nothing until it ends. If you already ran the connection test and did not clean up, there is nothing to sign in to or approve. Otherwise, steps 1 and 2 above apply once.

At the end it prints the time and text of each status. Compare them with what Duet told you without being asked:

| Status | What it shows |
| --- | --- |
| 1. Nothing is waiting | Whether a session's first answer raises an alert |
| 2. Approve PR 12 | Whether Duet learns that you are needed |
| 3. Approve PR 12 and PR 13 | Whether a second alert arrives while the first is still open |
| 4. Nothing is waiting | Whether Duet is also told when it is over |

If an alert is missing or two arrive together, repeat it with more time: `node tools/duet-test/alerts.mjs --every 5`. Keep the Mac awake while it runs.

The session can only read the made-up status. It has no shell, file, web, session-list or messaging tools.

## Clean up

Both tests use the same folder. To sign out and delete it:

```sh
node tools/duet-test/send.mjs --clean
```
