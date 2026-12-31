# BranchValet security architecture

The [two BranchValet consoles](../issue_agent_orchestration_flow.md) share a Docker environment for each provider. Claude and Codex use separate environments. Each provider has two long-lived containers. The **agent** edits code and runs commands. Its **Squid proxy** decides which outbound connections to allow. This keeps the network policy outside the environment that executes repository code. GitHub-hosted Copilot runs outside this architecture.

## Network layout

```text
BranchValet host (Issues console and PR Dispatcher)
  │
  ├─ GitHub CLI ── repository reads, labels, requests, PRs and comments
  ├─ Git transport ── fetches and pushes; copies commits to and from the agents
  ├─ PR test pipeline ── networked dependency installer ── offline test worker
  │
  ├─ Claude agent ── Claude internal network ── Claude proxy ── Claude egress network ── Anthropic
  │
  ├─ Codex agent ─── Codex internal network ─── Codex proxy ─── Codex egress network ─── OpenAI
  │
  └─ Shared Blender queue ── temporary headless worker (no external network)
```

For example, starting Claude brings up both `branch-valet-agent-claude` and `branch-valet-proxy-claude`. The agent joins only its internal network. The proxy joins both networks and answers to `agent-egress:3128` on the internal one. Codex resolves that same alias to its own proxy. Keeping these networks separate lets each proxy enforce a different provider allowlist.

The [runtime launcher](../tools/agent-sandbox/bin/agent-runtime.sh) sets proxy environment variables for applications. Removing them does not create a direct internet route. A client that ignores the proxy generally loses internet access. Docker's [internal network documentation](https://docs.docker.com/reference/cli/docker/network/create/#network-internal-mode---internal) also describes an important exception. Peers on that network and services exposed on its host gateway can still be reachable. Keep privileged host services off those interfaces.

## Credentials and data boundaries

| Operation | Credentials and data |
| --- | --- |
| Host console | Uses your GitHub CLI token for every GitHub read and write, never passing it to a container. The host also controls Docker. |
| Git transport | Fetches and pushes run on the host in a private bare repository under `~/.branch-valet/git` ([`git-transport.mjs`](../src/git-transport.mjs)), with the token supplied by `gh auth git-credential`. Commits are copied to and from the container through `docker exec`. The bare repository has no checkout and ignores hooks and global Git configuration, so nothing an agent writes runs on the host. The diff that the Security step reads and the package that the tests run come from it too, not from the agent's checkout, where Git settings could hide a change. The package is written file by file from the commit, without `git archive`, which obeys attributes in the repository. Pushes never force, and send exactly the commit ID that passed the checks. |
| Settings of a repository | `.branch-valet/config.json` is read from the default branch on GitHub, never from a folder or a pull request, and can only hold [labels, models and limits](settings.md#shared-settings). A change that an agent makes in `.branch-valet/` stops in the Security step for your decision. |
| Installation and updates | The [first-time screen](first-run.md) runs only a fixed list of commands, each after your answer, and never as administrator by itself. It accepts no license for you. [Updates](updates.md#new-versions-of-branchvalet) come from npm and also need your answer. |
| Private data | Every unpushed commit and the PR summary are scanned on the host before the security review and again right before the push. The Privacy step asks about personal data, and the Security step about keys and credentials before anything else. See [privacy check](#privacy-check). |
| Decisions after a merge | An accepted finding belongs to one commit and one base. When the base branch moves before the push, the runner merges it, forgets every accepted finding of that work, and runs the privacy, security and test steps again on the result. |
| CI files | Changes to `.github/workflows` or `.github/actions` are confirmed in the same security review as the other findings, for their exact content. The host compares them again right before the push and refuses content you did not accept. Files already on the PR or merged from the base branch are not asked about again. |
| Reviews after a new commit | The record notes the commit at which you reviewed each file, on the host. The next review of that file lists every change after that commit, not only the ones that match a rule, because a change nearby can alter what an accepted line does. Lines that you rejected are followed to their new place and asked again until they change. If the earlier commit cannot be read, or what you rejected cannot be followed, more of the file is asked again, never less. A change in another file is only asked if that file matches a rule, as before. |
| Issue work | The host prepares the checkout and publishes. No phase of the work receives a GitHub token. |
| Issue discussion and Auto Send review | Get no GitHub token. The host prepares the checkout and includes the issue comments and the open PR with its reviews and comments in the prompt. Reopen a discussion for newer data. You choose the mode of each discussion. Read-only gives Claude only Read, Grep and Glob, and runs Codex in its read-only sandbox. Edit mode edits and commits code locally. When you ask the agent to publish and exit, the verified work command starts, with the same privacy and security checks, isolated tests and push as any other work. Reviews end with a verdict block that the host posts as an advisory comment, moving the issue to `status:ready` when changes are requested. |
| Issues created in Claude Duet or on GitHub | Created outside BranchValet, with the [Claude GitHub App](new-issues.md#connect-duet-to-github) or your own GitHub sign-in. The app's access is separate from your GitHub CLI token and limited to the repositories you select. BranchValet shares no credentials with Duet, and the [Duet session](duet-connection.md) gets none of them. BranchValet cannot check them for private data before they are published. Whoever creates the issue is responsible for that. Agents receive the issue text as untrusted data. |
| Releases | The host makes the commit in its bare repository, without a checkout, and pushes it after the privacy check, the isolated tests and a check that [only the version and the changelog](releases.md#only-the-version-and-the-changelog) change. `npm version` runs on the host in an empty folder with the two npm files and with scripts off. The agent that writes the [release notes](releases.md) has no tools and gets the changes as untrusted data. Its answer can only fill in one sentence per known pull request, a level and a summary, without links or mentions. The host creates the tag and the GitHub release only for a release pull request that you merged. |
| Status for Claude Duet | The consoles write a status and an event log under `~/.branch-valet/bridge`, from a fixed list of fields without free text, screened with the built-in privacy rules. An optional Claude Code session, off by default, reads them and can [ask for actions](duet-connection.md#act-from-duet) that a console offers. The console checks each request again. Accepting findings, keys, packages or CI files also needs a button that Claude Code shows and Claude cannot press. The findings on that button, without keys, and the console's short answers become part of the conversation that Anthropic stores. If you turn them on for a repository, the host also writes [state labels](labels.md#state-labels-for-claude-duet) on GitHub with your token. They are off by default, and never say why work stopped. It runs on the host as your user, outside Docker, and gets no GitHub token. Its limits are those of Claude Code. See [what limits the session](duet-connection.md#what-limits-the-session). |
| New issue analysis and discussion in the Issues console | Agents get no GitHub token. The host prepares a disposable copy of the default branch and passes the item with the titles of other items and issues. Analysis can only read: Claude gets Read, Grep and Glob, Codex its read-only sandbox. A discussion can run commands in its own disposable copy and returns only a draft, which the host validates. Issues are created by the host after you confirm. An imported file is read by the host and its text goes to the provider you choose, without a copy of the code. Claude gets no tools, Codex its read-only sandbox. |
| Choice of agent and model | Claude reads a ready issue in a disposable copy of the default branch, with Read, Grep and Glob only and no GitHub token. Its answer can only name one of the two agents and one of three levels. The host adds those two labels on GitHub. The reason and the results stay in `~/.branch-valet/routing`. |
| Usage records | A program in the agent container starts each unattended turn, passes its output on and notes tokens and usage percentages in `/tmp`. The host takes only numbers and model names from that note, and never uses them to start or stop work. It also asks each tool in its container for the account's limits, without calling a model. No sign-in data leaves the container. For Copilot, the host asks GitHub through `gh` with its existing sign-in and keeps only the plan, the credits and the percentage. The records stay in `~/.branch-valet/usage`. The usage page comes from a read-only server on `127.0.0.1` that ends with the console that opened it, with a key in its address that changes each time and a check of the host name. Its content policy allows only its own files. |
| Dashboard export | The Issues console and `branch-valet export` write `~/.branch-valet/export/dashboard.json` and a history under `~/.branch-valet/history`, readable only by your user. They hold numbers, dates, fixed words, repository names, GitHub links and issue titles. In the export, titles that the built-in privacy and key rules recognize are left out. Nothing is sent anywhere, and nothing reads these files to start or stop work. |
| PR review and test analysis | With Auto Send on, a [`reviewer:` label](labels.md#reviews-by-label) starts a review without a key, but not on a pull request from outside the project. The host sends the model a description, diff and optional test output. Reviews also get recent comments and saved discussion notes, and can open the PR head in a sandboxed live browser and run its `package.json` scripts in the same offline container, which holds no credentials. The command gets no GitHub token. Model access uses the provider’s shared sign-in. |
| Security review summary | Opening a paused security review sends the flagged files' names, reasons and diffs to one agent, preferably not the author's provider. Private data, keys and credentials were decided before that, and keys, credentials and values you accepted are masked in what it gets. It gets no tools and no GitHub token. Its text is shown as an untrusted opinion and never accepts or rejects anything. The result is saved with the request, so reopening it does not run again. |
| PR **D** discussion | The host copies review context and the diff to a temporary directory. Claude gets Read or Codex runs read-only. The CLI gets no GitHub token. The snapshot is removed on exit. Provider history can persist. |
| PR **R** follow-up | The dispatcher provides a separate persistent checkout and handles publication after verification. With Auto Send on, the label `test:changes-needed` or `review:changes-requested` starts it without a key. GitHub decides [who can set those labels](labels.md#test-result-labels). Only comments and reviews by [people with a role in the repository](#who-can-take-part), and by Copilot, reach the agent, as untrusted data. |
| PR **D → e** edit discussion | Uses the persistent PR checkout. The CLI gets no GitHub token; the review context includes linked issues. Its commits go through the Review update pipeline: privacy and security checks, isolated tests, then the host pushes and comments. |
| Live test (**b**) | The app runs from the checked commit in a container with the sandbox limits (read-only root, no capabilities, 1 GB memory) on an internal network with no internet access. A host relay on `127.0.0.1` forwards one random port through `docker exec`; Docker publishes no port. The app's pages run in a throwaway Chromium-family profile, isolated from your normal browser session. A [proxy on the host](../src/live-proxy.mjs) lets that browser reach only the address of the test: no internet, no other service on this computer or your network. Do not type personal data or browse elsewhere in that window. A PR head only gets its base dependencies, installed without lifecycle scripts. |
| Review publication | The host posts reviews as comments with your token. It never submits an approval or change request. The owner approves and merges. |

The host token is the only GitHub credential. Everything the consoles publish appears under your account. Reviews publish model-generated text automatically. Inspect sensitive changes before starting a review.

The [test pipeline](../src/pr-workers.mjs) downloads manifests from the selected base commit. A temporary installer with ordinary Docker networking accepts integrity-pinned npm registry dependencies and disables lifecycle scripts. A second worker receives the selected head archive and read-only dependencies. It checks for matching manifests before running project scripts, with networking disabled, no host checkout and no provider credentials. The worker copies dependencies into its executable temporary filesystem for build tools. Both implementation providers have a separate dependency preparation step described in the [sandbox guide](../tools/agent-sandbox/README.md#unattended-codex-permissions).

### New projects

- **A repository without `package.json`** counts as a project without packages. The first issue creates it, and it may write any field except `workspaces` and `bundleDependencies`. The first pull request needs both `package.json` and `package-lock.json`, with a `check` or a `test` script.
- **Every package still needs your approval**, also the first ones. When npm says that approved versions do not fit together, none is installed. The agent gets the reason and asks again with other versions. This also counts for projects that already have packages.
- **The checks have no browser and no network.** The agent keeps tests that need a browser in another script.
- **`overrides` need your approval too**, in every project. They replace a version that another package brings, for example to fix a vulnerability. Each one is an entry of its own in the package request, with an exact version from the npm registry. An alias (`npm:`), a range, an address or a file is refused, and the agent gets the reason once to correct it. The security check reads the lockfile that results from them.
- **The scripts of the new `package.json`** appear in the Security review.

## Who controls the policy?

The [proxy image](../tools/agent-sandbox/proxy.Dockerfile) contains the [Squid rules](../tools/agent-sandbox/proxy/squid.conf). The agent has no mount of the proxy configuration and no Docker daemon socket. Under this configuration, a process in the agent cannot edit the proxy's rules, restart the proxy, or attach itself to an internet-enabled network through Docker. The host dispatcher retains Docker control. Treat its source, Docker daemon and images as trusted infrastructure. The launcher refuses a Docker version with [known ways out of a container](../tools/agent-sandbox/README.md#build-and-launch), and base images and agent tools have [exact versions](updates.md).

Both containers run as unprivileged users with read-only root filesystems, all Linux capabilities dropped and privilege escalation disabled. The agent has writable workspace, home and exchange volumes, plus temporary storage. Stopping a container preserves its volumes. A container works for one repository at a time. For another one, it is destroyed with its volumes, and only the sign-in is kept. See [changing repositories](container-reset.md). Issue and PR tasks of that repository share the environment. Separate directories and conversations do not isolate processes running as the same user. Treat the entire provider container as one trust boundary.

Squid allows HTTPS CONNECT tunnels on port 443 to these destinations and denies other requests by default. A local model is the exception: the proxy of that agent allows HTTP on port 11434 to `host.docker.internal`, and only `/api/tags` and `/v1/`.

| Scope | Allowed destinations |
| --- | --- |
| Claude only | `api.anthropic.com`, `claude.ai`, `platform.claude.com` |
| Codex only | `api.openai.com`, `auth.openai.com`, `chatgpt.com` |
| Grok only | `cli-chat-proxy.grok.com`, `auth.x.ai` |
| Ollama only | `host.docker.internal:11434` |

You can [add addresses](settings.md#network-of-the-agents) in your personal settings, for both agents. A repository cannot, and GitHub's own addresses are always refused. GitHub and the npm registry are outside this runtime allowlist. Image builds and temporary npm installers use separate network access. To change policy, review the launcher and Squid rules together, then rebuild and restart the affected provider through the dispatcher. Avoid granting the agent Docker access to fix a connection problem.

## Who can take part

On a public repository, anyone can open issues and pull requests, comment and post reviews. BranchValet only acts on what comes from **people with a role in the repository**: GitHub reports the author as `OWNER`, `MEMBER` or `COLLABORATOR`. The Copilot apps of GitHub also count, so that their reviews can be addressed. Other apps, and people who only contributed before, do not. The rules are in [`trust.mjs`](../src/trust.mjs).

| From someone else | What happens |
| --- | --- |
| Issue | Agents do not analyze, start, review or discuss it, whatever its labels say. Its author could change the text after you label it. The list shows **Outside**. To take it, open an issue of your own. |
| Comment or review | Left out of what agents get. They only learn how many were left out. **V** shows them to you in a section of their own. |
| Verdict in a review | Does not count, also when it copies the first line of a BranchValet review. |
| Pull request from a fork | No agent reviews, tests, discusses or edits it. It does not count as the PR of an issue, even with "Fixes #12" in its text or a branch named `agent/issue-12`. |

The author is checked again right before an agent starts. If GitHub does not say who the author is, the answer is no.

**What this does not cover.** In an organization, `MEMBER` includes people without write access to this repository. A collaborator can still paste text that someone else wrote. When Claude or Codex drafts new issues, it gets the titles of existing ones by anyone, to find duplicates; it can only read, and you confirm each draft. Whoever has write access can change code, labels and workflows.

**Limit GitHub too.** BranchValet decides what its agents get, not who can write on GitHub. In the repository's **Settings**, set **Pull requests** to [collaborators only](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/disabling-pull-requests). [Interaction limits](https://docs.github.com/en/communities/moderating-comments-and-conversations/limiting-interactions-in-your-repository) also block issues and comments, for up to six months at a time.

## Prompt injection and remaining risks

Treat issue bodies, comments, pull requests, dependencies and repository scripts as untrusted. For example, if a malicious build script tries to upload files to an unrelated website, the proxy denies that destination. The same script could still read files available to the agent or send data to a permitted service. Squid sees the requested hostname and port. It cannot see what is sent to a permitted one, so data can still reach the model provider. Agents hold no GitHub token and cannot reach GitHub.

- Use a fine-grained token limited to the target repositories, with Contents, Issues and Pull requests write and no Workflows permission. A classic token works too, but it reaches every repository you can access. See [agent configuration](../README.md#agent-configuration).
- Protect the default branch with a ruleset that requires a reviewed PR and allows no bypass, so no token can change it directly.
- Keep unrelated credentials and personal files out of agent volumes. Protect the default branch and require independent review and CI checks.
- If a session appears compromised, stop the task and provider pair, revoke exposed credentials and inspect persistent workspaces, logs and remote changes before restarting. Stopping alone leaves saved data in place.

## Local records

Issue task output can contain commands, responses and terminal input. PR logs retain up to 100 events per repository and PR, including error excerpts. Keys, common token patterns and passwords are masked for display, but logs can still contain secrets. Inspect them before sharing. The [state inventory](../issue_agent_orchestration_flow.md#state-and-lifetime) lists storage and cleanup behavior.

## Reading the dashboard

The provider row combines the agent and proxy states. Authentication is checked separately in the provider menu. A saved login can survive a stop. RUNNING describes Docker state and does not guarantee a working login or successful upstream connection.

| Agent | Proxy | Display and effect |
| --- | --- | --- |
| Running | Running | RUNNING. The provider has its expected network path. |
| Running | Stopped or missing | PARTIAL. Local processes may continue, but model requests through the proxy fail. |
| Stopped or missing | Running | PARTIAL. The proxy cannot perform issue work on its own. |
| Neither running | Neither running | STOPPED, or MISSING if both containers are absent. |

Use **a**, the number of the agent, then **3** for Details to identify which component is down. In the list, `no answer` means Docker state could not be read, and `outdated` flags an agent image or source mismatch. Finish active work, then press **r** to restart that provider. Quitting the dispatcher leaves the provider containers running.

## Headless Blender

Both providers submit scripts through a local socket in their own container. The Issues console reads requests through a Docker exec relay and runs one job at a time. The [queue](../src/blender.mjs) supplies fixed Docker arguments and passes the job through standard input. The agent never needs Docker credentials.

Each [worker](../src/blender-worker.py) starts from a local image with networking disabled, a read-only root, bounded temporary storage, no host or agent volume mounts and no agent credentials. It has a 3 GiB memory limit, three CPUs and a 240-second timeout. The agent client validates returned filenames and GLB structure before writing files. PNG checking covers only the signature. Treat all artifacts as untrusted.

**IDLE** means the image is available and no headless worker is running. **BUSY** indicates an active job and **+N** counts waiting requests. **NO IMAGE** and **UNKNOWN** indicate a missing image and a failed Docker query respectively. The interactive Blender MCP and viewer containers have a separate lifecycle. See [Blender setup and troubleshooting](blender.md).

## Privacy check

[Private data](../README.md#privacy-check) is looked for on the host, before the security review and in `push()` itself. Privacy and Security are separate steps with their own result, and a push needs both. They never run at the same time: the security review sends the flagged diffs to another agent, so it only starts once personal data, keys and credentials are decided. Both read a complete scan of every unpushed commit, so a key that a later commit deleted is found too. While you decide about a commit, the findings of its scan are kept in the workflow record, without values, so accepting something does not scan the same commit again. Any other stop, a new commit, a new base or another PR summary needs a new scan, and `push()` always makes its own. A push with a finding that you did not accept is refused, whatever started it.

**What is read.** The host copies the commit into its private bare repository and lists every commit that GitHub does not have. The list comes from refs that only the host writes, when it fetches from GitHub. Each file version those commits add is read in full and compared with the version before it. The final diff is not used, because it hides data that was added and then deleted. Git attributes, file names and text encodings do not exclude anything. Merge commits are checked for content that neither side had. Files over 20 MiB cannot be read and pause.

**What looks at it.** Built-in rules in [`privacy.mjs`](../src/privacy.mjs) find keys, passwords and personal data. Numbers with a check digit are validated. [Gitleaks](https://github.com/gitleaks/gitleaks) v8.30.1 finds tokens. It runs from an image pinned by digest, with networking disabled, a read-only root, no capabilities and no credentials. It sees numbered copies of the files, so a repository cannot add a configuration, an ignore list or a skipped path, and `gitleaks:allow` comments are ignored. The copies live in an owner-only temporary folder and are deleted after the scan. Every scan also contains a random made-up token. If the scanner does not report it, or fails, nothing is pushed.

**Text on GitHub.** The host posts new issues, agent reviews and test reports itself, and each one goes through the same rules, scanner and policy right before it is posted. The exact text that passed is what gets posted. Names, published values and the policy come from the base branch of the PR, or from the default branch for an issue, fetched from GitHub. In a review, values that the PR head already publishes do not ask again. If the check fails, nothing is posted. Issue edits by BranchValet only change labels from a fixed list, so they carry no text.

**What is kept.** The saved request holds the rule, file, line, commit, a masked preview, the masked line and a hash. The hash uses a random key in `~/.branch-valet/privacy.key`, so it cannot be reversed by trying likely values. The value itself is not saved with the request or sent to an agent. The agent's own checkout still contains it, and a rejected PR summary stays in the local record until the agent writes a new one. A held issue, review or report stays in the memory of the console, never in the workflow record. An issue draft and the output log of a review are stored locally with their full text.

**What the review shows.** The host reads the diff of a finding from its private bare repository, not from the agent's checkout, so the agent cannot change it. Values are masked again for display. If a value cannot be found again in the diff, its whole line is replaced with the masked line of the finding. The request also keeps the hashes of the keys found in the same scan, so that Privacy masks a key that Security has not asked about yet.

**Images.** An image of a pull request never goes to the terminal as it is, because terminals have had flaws that a crafted file can use. A throwaway container decodes it and writes a new PNG without metadata. The container has no network, mounts or credentials, a read-only root, no capabilities and a 25-second limit. SVG files are only shown as text.

**After a rejection.** The agent is told to rebuild its unpushed commits. Commits already on GitHub are never rewritten. The next check reads the commits again, so a deletion on top of them is not enough.

**Limits.** The agent's provider may have seen the data while the agent worked. The check controls publication on GitHub, not what an agent reads. Text written directly on GitHub or by other tools, and the contents of images, documents and archives are not checked. Turn on GitHub's [push protection](https://docs.github.com/en/code-security/secret-scanning/push-protection-for-users) as a second layer for secrets, also for manual pushes.

## Implementation security review

The host inspects committed diffs before dependency decisions and final verification. Heuristics flag npm script edits, executable modes, symlinks, tracked hook directories, shell scripts, build configuration, GitHub workflows, the skills and BMAD scripts that agents follow, and common process or shell calls. This is a review aid. The dispatcher also checks for executable local hooks and configured hook paths during inspection and disables Git hooks during automated checkout and push. Obfuscated execution, runtime behavior and code already run during development can escape detection. The diff scan covers dispatcher-managed issue work and PR fixes. Standalone PR tests retain their base-manifest restriction.

The manifest-only Docker helper resolves approved direct packages and audits lockfiles with [npm audit](https://docs.npmjs.com/cli/v11/commands/npm-audit/). The public registry receives dependency metadata. New and changed high or critical advisories pause the task. Registry audit outages warn by default and stop installation when npmAudit.required is enabled. Results apply to known advisories and do not certify package safety. Resolution and installation use fixed commands without model prompts, shell interpolation of package requests, agent credentials, project source or install scripts. Packages can still execute when imported or tested. Keep development and test environments isolated.

The protected workflow record includes reasons, selected packages, decisions and guidance. A pending request can be answered in two ways: in a console, by whoever operates its terminal, or [from Claude Duet](duet-connection.md#act-from-duet), through the limited session. From Duet, accepting always needs the confirmation button. The button does not prove who pressed it: anyone who can use your Claude account or this computer can. Deployment outside the bundled launchers needs independent controls.

### OSV trust boundaries

The updater downloads Google's [npm snapshot](https://osv-vulnerabilities.storage.googleapis.com/npm/all.zip) to a private staging file. The dispatcher fingerprints it, validates a known advisory with the pinned scanner and atomically replaces a local pointer. Scheduled updates share the updater slot. A failed validation leaves the prior pointer intact. The content hash identifies the snapshot for cache invalidation. It is not a signature.

The [offline scanner](https://google.github.io/osv-scanner/usage/offline-mode/) runs with Docker networking disabled, no credentials, all capabilities dropped and no repository configuration. Only the generated lockfile copy and advisory zip are mounted read-only. It checks the reported package inventory against the lockfile. Its [JSON output](https://google.github.io/osv-scanner/output/) supplies advisory groups, identifiers and severity scores. Missing inventory or malformed output stops the workflow. OSV reports known advisories and does not replace source review. Records for the same package and exact version merge when their advisory identifiers overlap. The comparison preserves the highest severity, all identifiers and both sources. Registry reports are filtered per installed version with the npm container’s bundled semver library. Parent references provide context for transitive advisories.

Base and candidate use the same OSV archive. The cache key includes both manifests for each revision. Each decision is scoped to the affected package, version, integrity, development or runtime scope, advisory identifiers, severity and score. Ordinary inherited findings are informational. A known malicious package requires explicit review even when inherited. Findings without a shared identifier remain separate. npm audit is queried live, so its data can change between calls.
