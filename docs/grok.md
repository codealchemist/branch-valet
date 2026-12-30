# Grok

Grok works on issues and reviews in its own container, like Claude and Codex. It is off until you choose it. It needs a Grok account that includes [Grok Build](https://github.com/xai-org/grok-build), xAI's command line tool.

## Add it to a project

1. Run `branch-valet setup` in the project and mark **Grok**. This builds its image and shows a link and a code to sign in with your Grok account.
2. Close and open the console, if it was open.
3. Put `agent:grok` and `status:ready` on an issue. Or put `reviewer:grok` on a pull request.

The sign-in stays in the Docker volume `branch-valet-grok-auth`. All your repositories use it, so another project needs only the first step, without the sign-in.

## After you change your plan

Grok's tool does not say which plan it uses. If it still names the free limit after you subscribed, check on grok.com that the plan is on the same account. Then press **a**, open Grok and press **6** to sign in again.

## What it sends to xAI

Grok sends to xAI the files that it reads for its work, as every agent does with its provider. In July 2026 its tool was also [found to upload whole repositories](https://thehackernews.com/2026/07/grok-build-uploads-entire-git.html), with their history. xAI turned that off in its server, and the code is still in the tool.

BranchValet does not depend on xAI's server for this. The image has a [settings file](../tools/agent-sandbox/agents/adapters/grok/etc/requirements.toml) that turns off the uploads of repositories and sessions, the usage data and the feedback. It belongs to root, and the tool puts it above its server, its variables and your account's settings.

This was checked with version 1.0.121, a made-up account that had not opted out, and a simulated server that turned the uploads on. Without the file, the tool sent its session and a file of the repository that was never committed. With the file, it sent only the requests to the model.

**What this does not cover.** The uploads go to the same host as the work, so the proxy cannot refuse only them. The protection is a setting of xAI's own tool, and a new version could ignore it. Repeat the check when the version changes. For a repository that must not leave your computer, do not use Grok.

## Differences

- **Reviews** can run commands, for the diff and the browser, like those of Claude. Grok loses its tools to edit files there, but a command can still write in the checkout of the review, which is never published. A read-only discussion has no commands.
- **A discussion** asks once per checkout whether you trust its folder, when the repository has files such as `AGENTS.md`. Answer **y**. This also lets the repository start its own hooks and MCP servers for Grok in that checkout.
- **Usage limits** are shown when Grok runs into one, without the time when it ends. The console shows no percentage, because the tool does not give it yet.
