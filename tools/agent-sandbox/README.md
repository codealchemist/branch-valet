# BranchValet agent sandbox

The [BranchValet consoles](../../README.md) share one persistent Claude container and one persistent Codex container. Each works for one repository at a time and has a Docker workspace volume and a private home volume. Issue branches and CLI session histories survive dispatcher exits and container stops. They do not survive a [change of repository](../../docs/container-reset.md), which destroys the container and its volumes and keeps only the sign-in. The selected host project and host home are never mounted. GitHub credentials never enter the containers.

## Build and launch

Install Docker Desktop 4.86.0 or later, or Docker Engine 29.7.0 or later. Earlier versions have [known ways out of a container](https://docs.docker.com/security/security-announcements/) through `docker cp`, so the launcher refuses to start an agent with them, and the Issues console says so when it opens. A newer version is better: update Docker when it offers to.

Authenticate the host with `gh auth login` or provide `GH_TOKEN`/`GITHUB_TOKEN`; the host uses that token for checkout and publication. Use a fine-grained token restricted to the target repository with **Contents: Read and write**, **Issues: Read and write**, and **Pull requests: Read and write**. Contents permission is required to clone and push issue branches; issue permission is required to manage issue state and comments; pull request permission is required to create and update PRs. The GitHub identity must also be allowed to create standard repository labels in the first-time screen. Claude Code and Codex both support account sign-in without an API key.

`branch-valet setup` builds the images and opens the sign-ins. To do it by hand in a checkout, sign in to Claude from an interactive terminal with this command.

    tools/agent-sandbox/bin/sign-in.sh claude

This starts the reusable Claude container, runs `claude auth login`, and stores the account credentials in its home volume. When the container changes repository, only the sign-in is copied, to the volume `branch-valet-claude-auth` and from there to the new home volume. The browser sign-in can be completed on the host; if the browser does not return automatically, follow Claude Code's prompt to paste the login code into the terminal.

For Codex, start the headless ChatGPT sign-in from an interactive terminal.

    tools/agent-sandbox/bin/sign-in.sh codex

The script runs `codex login --device-auth` inside a container. Open the displayed URL, sign in with the same ChatGPT account, and enter the one-time code. Device code sign-in may need to be enabled in your ChatGPT security settings. The credentials stay in Docker's named volume `branch-valet-codex-auth` (or the volume named by `CODEX_AUTH_VOLUME`); they are never mounted from the host filesystem. Keep that volume private. To remove the saved sign-in, remove that volume with `docker volume rm branch-valet-codex-auth` after stopping agent runs.

Press **a** and then the number of an agent in either console. Use **6** to sign in and **1** to start the agent and proxy. [`branch-valet setup`](../../docs/first-run.md) does all of this for you.

The following direct launcher examples use the host's GitHub CLI token. They start real implementation work outside the issue scheduler. Replace the repository and number before use.

    tools/agent-sandbox/bin/agent-runtime.sh work claude OWNER/REPO 123 "Implement issue 123"

    tools/agent-sandbox/bin/agent-runtime.sh work codex OWNER/REPO 123 "Implement issue 123"

The agent containers are named `branch-valet-agent-claude` and `branch-valet-agent-codex`; issue workspaces and home/session state use matching named Docker volumes. The [list of agents](../../README.md#agents), key **a**, shows the state of each one. Open an agent to start, stop or restart its containers, view details and agent output, or open an interactive shell inside the agent container. Containers stay running after the dispatcher exits; the dispatcher does not start either provider just to open the UI. The Issues console can start a stopped provider on demand. PR Dispatcher requires a running, signed-in provider for local jobs. All agents share one base image, and each has a thin layer with its own tool, so a new version of one tool does not rebuild the others. Image source fingerprints avoid rebuilding unchanged images. The base images and agent tools have [exact versions](../../docs/updates.md). The dispatcher deletes an issue's workspace and CLI session data after its PR is merged when the provider container is available; cleanup waits until a stopped provider is next started.

The runtime has a read-only root filesystem and persistent named writable volumes for `/workspace` and `/home/agent`, plus a temporary `/tmp`. No host directory is mounted. The runtime has no extra Linux capabilities, `no-new-privileges`, and process, memory, and CPU limits. Codex ChatGPT credentials use the configured auth volume mounted under the Codex home.

Codex runs each command in its own sandbox, bubblewrap, which needs new namespaces. Docker's default system call filter refuses them, and every command then fails with `bwrap: No permissions to create a new namespace`. So the Codex container uses [`codex-seccomp.json`](codex-seccomp.json): Docker's default filter plus `clone`, `mount`, `pivot_root`, `umount2` and `unshare`. The Claude container keeps Docker's default. The extra calls let a process in the Codex container reach more of the kernel of the Docker machine. Turning off the sandbox of Codex would lose more, because its reviews would no longer be read-only. A container that was made with another filter shows as outdated: restart it from the list of agents. On Linux hosts with AppArmor, Docker's own AppArmor profile also refuses `mount`; this was not tried.

Each provider gets an internal Docker network and an egress proxy. The proxy supplies the outbound internet route. Internal network peers and host gateway services can also be reachable. Squid permits HTTPS CONNECT to the selected agent's model API (`api.anthropic.com` for Claude or `api.openai.com` for Codex), and for Codex `auth.openai.com` for device login plus `chatgpt.com` for ChatGPT authenticated model requests. Claude account sign-in uses `claude.ai` and `platform.claude.com`; browser sign-in runs on the host. Other destinations and direct network access are denied. Squid's ICMP pinger is disabled because it is not used for HTTPS proxying and needs raw socket privileges. Each proxy stays up with its agent container until the user stops it. Initial image builds need normal package-registry access; unchanged images are reused.

The scripts of [BMAD 7](../../docs/bmad.md) run with `uv`, which normally downloads what they need. The image has a fixed `uv` and the three packages that they use (Jinja2, MarkupSafe and PyYAML), and `UV_OFFLINE` and `UV_NO_INDEX` keep it from looking elsewhere. A script that needs another package fails with its name.

Agents cannot reach GitHub at all, not even to read public data. The host prepares checkouts, adds the issue and PR text to the prompt, pushes and posts. No GitHub token enters the containers. The proxy filters destination hostnames, not what is sent to them, so an agent could still send data to its own model provider. Give the host token a fine-grained scope to only the target repositories. Protect the default branch with GitHub rulesets or branch protection. The host pushes verified commits and posts reviews. The maintainer merges.

## Work lifecycle and agent instructions

The operating guide in `agents/GUIDE.md` describes the workflow for both agents. A session gets it once, and again when it changes. The agent commits locally. The host verifies the commit before pushing, opening the PR and updating issue labels. It can also take user-requested implementation actions during an interactive discussion; discussion checks out the existing issue branch when available. It does not approve or merge its own PR. Merge is the completion boundary: stop the issue session and delete its stored state then. Issue closure alone does not trigger cleanup, unless the PR was closed too. If an issue is reopened, start a fresh session and retrieve historical context from GitHub only when needed.

The dispatcher gives each issue a work session and creates a second session for independent review with the other provider. Auto Send allows one active task per provider. When an issue's PR is merged, the dispatcher removes the issue workspace and both providers' saved session data. It does not keep a completed-issue archive.

## PR tasks in shared containers

The [PR console](../../docs/pr-dispatcher.md) runs reviews and test analysis in fresh temporary directories. Interactive **D** discussions use a separate temporary snapshot. These commands use provider sign-in without passing GitHub credentials. Agent homes and workspaces remain shared with other tasks from that provider.

**Send back** uses the `pr-work` launcher action with a repository key ending in `-pr` and the PR number. It checks the requested branch and expected head, refuses the default branch and dirty worktrees, and only fast-forwards existing branches. The dispatcher pushes verified commits to the selected branch. This session is separate from the original issue implementation and survives issue cleanup.

The consoles share a [resource scheduler](../../README.md#shared-resource-scheduler), but not their lists of tasks. Check both before stopping, rebuilding or opening a shell in a provider. See the [architecture guide](../../issue_agent_orchestration_flow.md) for the session lifecycle.

## Host/container handoff

For screenshots, the agent writes JSON files under `/exchange/out/screenshots/`. A spec has this shape:

    {
      "url": "http://host.docker.internal:3000/",
      "viewport": { "width": 1280, "height": 800 },
      "fullPage": false,
      "waitUntil": "networkidle",
      "waitFor": "main"
    }

Ask the host to retrieve the specs when a screenshot is needed:

    tools/agent-sandbox/bin/get-screenshot-specs.sh CONTAINER_NAME ./screenshot-specs

Install the host-side Playwright dependency and Chromium once, then capture a requested screenshot. `SCREENSHOT_ALLOWED_ORIGINS` is a comma-separated exact-origin allowlist; browser requests and redirects outside it are blocked:

    npm --prefix tools/agent-sandbox install
    npx --prefix tools/agent-sandbox playwright install chromium
    export SCREENSHOT_ALLOWED_ORIGINS=http://host.docker.internal:3000
    node tools/agent-sandbox/bin/capture-screenshot.mjs ./screenshot-specs/page.json ./captures/page.png

Return the resulting image to the container only when needed using `docker cp ./captures/page.png CONTAINER_NAME:/exchange/out/screenshots/page.png`. The agent can inspect it there. `host.docker.internal` is supported by Docker Desktop; on Linux, use a host-accessible URL configured for that environment.

The screenshot runner is a host-side capability. Its origin allowlist limits which host services the agent can request it to render. Browser authentication and host-local file URLs are intentionally not part of this initial interface.

## Unattended Codex permissions

The sandbox entrypoint sets the policy explicitly for unattended Codex issue work, issue reviews and PR fixes, including saved-session resumes. Interactive discussion uses the normal interactive CLI. Codex may remember settings in a resumed thread. The host passes the model and effort of each turn as `AGENT_MODEL` and `AGENT_EFFORT`, also when a session is resumed.

- Implementation uses workspace-write plus the current checkout's .git directory for staging, commits and branch operations. Normal sandbox protections outside the workspace remain in effect.
- Issue reviews use a read-only filesystem profile. Both profiles enable networking inside the existing provider network. Squid still restricts external destinations.
- With approval policy `never`, the CLI cannot pause to request permission. Denied operations fail. No sandbox bypass flag is used. Provider credentials still require appropriate repository scope, protected branches and independent review. The dispatcher does not enforce GitHub branch protection itself.
- Both providers receive npm dependencies from pinned base manifests through an isolated builder. See [verification before publication](../../README.md#verification-before-publication) for supported projects and recovery.

The entrypoint is part of the shared agent image. After updating, finish active work before using **Restart containers** (**r**) in the console on an outdated provider. Restarting rebuilds the image and keeps workspace and authentication volumes, unless the container belongs to another repository. See [network boundaries](../../docs/security-architecture.md).

### Live browser during agent work

Restart the provider container through the dispatcher after updating the agent image. Implementation and checkout-based review agents can invoke `browser-tool open`. The PR review CLI gets the same actions through the live MCP tool. First use builds the cached Chromium image and starts a disposable app and browser on a private network. The agent lease owns the pair, so repeated commands retain page state until that turn finishes. At most two sessions run at once across all agents, and one closes after 10 minutes without use. See [Docker cleanup](../../README.md#docker-cleanup).

The app must support `npm run dev -- --host 0.0.0.0 --port 4173`. Edit turns copy the working tree and installed dependencies. Use `browser-tool sync` after edits to transfer changed files and deletions. Start a fresh turn after dependency changes. Reviews use the PR revision. Its dependencies are installed when `package.json` and `package-lock.json` match the base branch, the commit the PR started from, or the packages the owner approved for that issue or PR. Otherwise the app does not start and the agent says why. Browser output and logs are untrusted. Use the WebGL probe to distinguish unavailable rendering from a passing UI check.

`browser-tool screenshot` prints the path of a PNG under `/tmp/browser-shots`. The relay writes that file, outside the agent's own sandbox, so it also works in Codex reviews, which are read-only. Claude opens it with its Read tool and Codex with `view_image`. PR reviews get the image itself from the MCP tool. Folders older than a day are removed with the next screenshot.

`browser-tool capture NAME` saves the current state in four screen sizes in a folder on the Mac, for the owner to look at before merging. The agent gets only the file names. See [local captures](../../docs/local-captures.md).

`image-optimize SOURCE DESTINATION.webp` makes the small version of a documentation image. See [documentation images](../../docs/documentation-images.md).

`browser-tool run SCRIPT` runs a script from `package.json`, such as `check` or `test`, in the app container. That container has the project's dependencies and a writable `/tmp`, but no network and no credentials. Reviewers have no dependencies in their own checkout, so this is how they run the project's checks. A script stops after five minutes.

GitHub Copilot does not use these containers. It works on GitHub's machines and has its own Playwright browser. To give it the project's dependencies, add `.github/workflows/copilot-setup-steps.yml` with `npm ci` to the default branch of the target repository. Copilot reviews use the same file. See [GitHub's guide](https://docs.github.com/en/copilot/how-tos/agents/copilot-coding-agent/customizing-the-development-environment-for-copilot-coding-agent).

There is no GPU, so WebGL runs in software and a 3D page draws one or two frames per second. Browser actions therefore wait up to 60 seconds.

The browser runs as a non-root user with Chromium sandboxing. Its seccomp profile derives from Playwright v1.57.0's Docker profile and permits chroot inside Chromium's sandbox namespace. It is under the Apache License 2.0. See [third-party notices](../../THIRD_PARTY_NOTICES.md).
