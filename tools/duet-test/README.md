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

To sign out and delete that folder:

```sh
node tools/duet-test/send.mjs --clean
```
