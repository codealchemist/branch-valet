# BranchValete PR Dispatcher

Run the PR console on its own or alongside [Issue Dispatcher](../README.md). From the BranchValete checkout, install dependencies once and start the console.

```sh
npm ci
npm run prs -- ../horizon-shelter
```

Starting this console leaves the issue queue and Auto Send setting unchanged. The consoles share agent containers. PR Dispatcher polls GitHub every minute. It reads up to 100 open PRs and 200 open issues. Selecting a PR refreshes its linked issue labels individually. Use an authenticated GitHub CLI with repository read access. Label changes, review requests and posting comments also require write permissions.

## Find unattended work

Select with ↑/↓ or j/k. Look for **unattended** or **new commits**. Unattended means the console found no recorded review, open request, pending linked issue review or active local PR task. Someone may still be reviewing privately. Drafts support inspection and discussion. Reviews, tests and fixes require an open, non-draft PR. CI, GitHub's review decision, local test results and review comments are independent. A missing CI result never counts as a pass.

| Key | Action |
| --- | --- |
| m | Toggle machine, agent and container stats |
| a | Follow active review and test progress for the selected PR |
| r | Start a review with automatic publication, choosing a provider if unassigned |
| D | Discuss reviews interactively with Claude or Codex |
| f | Send a reviewed PR back to Claude or Codex for fixes |
| t | Choose Claude or Codex to interpret an isolated npm test run |
| w | Choose work already assigned by a reviewer or tester label |
| l | Set one reviewer, tester or author label on this PR |
| L | View recent PR logs, then press r to reload |
| d / e | Inspect the diff or this session's local reports |
| P then y | Post a test comment or retry a failed review decision |
| c / C | Manage shared Claude / Codex containers |
| o / g / q | Open on GitHub, refresh or quit |
| Tab / Shift+Tab, ←/→, Enter | Navigate action rows, select and activate |
| PgUp / PgDn, Esc | Scroll details and return one level |

On a Codex PR without a reviewer, press **r**, then **3** to request Copilot. With `reviewer:copilot` already assigned, **r** or Enter on **Review · copilot** sends the request immediately and may consume Copilot allowance. To switch reviewers or resolve duplicate assignments, use **l → Reviewer** before starting the review.

Use **l** to change labels without starting work. Each dispatch records `reviewer:<provider>` or `tester:<provider>` on the PR before requesting the job. A label describes assignment, even if the subsequent request fails. No automatic retries. Check the request status and error before trying again.

## Interactive discussion

Select a PR and press **Shift+D**. Press **Enter** for the highlighted provider (the assigned local reviewer comes first when available), **1** for Claude or **2** for Codex. The provider must be running and signed in. Use **/exit** to return to the PR list. Lowercase **d** opens the diff. Discussion is available even before a review has been posted, when no local job is active on that PR.

Each discussion starts a fresh interactive CLI session with the PR description, reviews, conversation and inline comments, diff and current local reports. The host loads a snapshot before opening the discussion. By default the CLI runs in a temporary directory with Claude restricted to Read or Codex in read-only mode. BranchValete passes no GitHub credentials to this CLI and removes the temporary snapshot on exit. An issue discussion instead uses the implementation workspace and can make changes. The provider may retain conversation history. Read-only discussion does not publish a decision or send changes back.

For an open, non-draft PR from this repository with no pending review request, press **Shift+D**, **e**, then **1** for Claude or **2** for Codex. Edit mode uses the selected provider’s persistent PR fixes checkout and the same dependency and security checks as **f**. Ask the agent to try edits and run tests. Ask the agent to commit the edits you want to review. When the session closes, Review update opens for the proposed commit. Press **Esc** to leave and **u** on the PR to reopen it, including after restarting the console. Choose **d** for the diff, **o** for Sublime Text, or **f** to select a changed file. Run **s** for security checks and **t** for isolated tests in either order. Once both pass, **P** pushes the commit and posts its summary. Choose **r** to request a fresh review of the published revision.

**Publish during a discussion.** Ask the edit agent to prepare a PR comment or commit update. Press **Ctrl+]** to open the dispatcher's confirmation in the same terminal. For a commit update, the dispatcher imports the exact commit into a temporary host Git repository, checks its ancestry, runs security checks and isolated tests, and lists the changed files. For a comment on the current PR head, it previews just the comment. Review the PR, branch, commit and exact Markdown. Type **publish** to approve or press **Enter** to cancel. Press **Enter** again to return to the agent. A moved PR head requires refreshing the discussion. Security findings can be inspected through **Review Update → Security** after leaving the discussion.

The agent writes `{"kind":"comment","commit":"<current PR head SHA>","comment":"<public Markdown>"}` to `/tmp/dispatcher-publish-$DISPATCH_LEASE.json` in its container. For an update, use `"kind":"update"` and the new local commit SHA. Commit any new captures and link to paths on GitHub in the comment. The request itself grants no publication authority. The host publishes only after confirmation. This interactive path requires a POSIX terminal with Python 3, Git and authenticated GitHub CLI on the host.


## Review and follow-up

**r** authorizes Claude or Codex to publish findings with an approval or request for changes as `codealchemist[bot]`. Copilot controls its own reviews. Historical **advisory OK** and **advisory fixes** comments do not count as formal decisions.

### GitHub App setup

The included [App configuration](../github-app/config.json) uses `codealchemist`. Install the App on the target repository with **Pull requests → Read and write**. If you change the App permissions, approve the new grant on the existing installation too. A read-only installation blocks publication even when the App requests write access.

To use another App, set `slug` to the registered app slug, `issuer` to the App ID or Client ID, and `keyPath` to the private key file relative to the dispatcher checkout. Use `PR_APP_ID` to override the issuer and `PR_APP_KEY_PATH` to point to a private key outside the checkout. Keep the key readable only by its owner and out of version control.

Run `npm run prs -- ../horizon-shelter check-app` to verify the installation and request a short-lived token scoped to that repository and pull request writes. This check publishes nothing. The dispatcher signs requests on the host. Only formal reviews use the App. The GitHub CLI account still handles test comments, labels and implementation work. If App authentication fails, the report remains available for retry in the current session.

### Read the result and send work back

The row shows the latest decision on the current head. Later comments leave that decision visible. **New commits** means the previous review is out of date. The details pane shows GitHub’s overall decision and review bodies, newest first. **Not posted** means you should check **e** for the local report. If publication failed, press **L** for the error and check GitHub for an existing review. Press **e**, choose the report, then **P** and **y** to retry. A malformed decision requires a new review.

Use **o** to discuss findings on GitHub, add instructions or merge an approved PR yourself. The tool never merges. To request changes on an open, reviewed, same-repository PR, press **f**. If the PR and linked issue labels identify a single Claude or Codex author, **Enter** selects that original agent. Otherwise choose a provider. **1** always selects Claude and **2** always selects Codex. Confirm with **y**. An override applies only to this run. The dispatcher supplies review feedback to a separate PR session. It verifies local commits before pushing fixes to the existing branch. Press **G** to inspect the workflow. After three failures, inspect the diagnostics and explicitly send back again to resume. Keep the implementation agent and next reviewer independent. Labels stay unchanged. Discussion transcripts are not included in the handoff. Put any additional instructions in a GitHub comment first. Use **r** when you want another review.

## Diagnose failed work

Select a PR and press **L** (uppercase). Use PgUp/PgDn to scroll, **r** to reload and Esc to return. The newest event appears first. Look for the last stage, provider, commit prefix, decision, test exit or GitHub error. A stage without a completion event can indicate work still running or an interruption.

Logs are local to this user under `~/.issue-dispatcher/pr-logs`. Each repository and PR retains up to 100 events across restarts. Error excerpts may contain sensitive project output. Common credentials are masked. Reports themselves stay in memory, so retry a failed publication before closing the console.

```sh
npm run prs -- ../horizon-shelter logs 30
npm run prs -- ../horizon-shelter check-app 30
```

The second command checks current GitHub App access and adds a separate diagnostic event for that PR. It does not publish a review.

## Live usage and available actions

Press **m** and toggle **1** Machine, **2** Agents or **3** Containers. Press **Esc** to return. Each console has its own [stats settings](../README.md#cpu-and-ram) for the session. Active PR jobs show the provider, number, role, elapsed time and current step even with all stats hidden. Docker samples refresh independently of GitHub polling, every two seconds when the previous sample has finished. A dash means no measurement is available. **Shared** readings include other work in the same agent container, including Issue Dispatcher tasks. **Worker** readings come from the temporary dependency or test container. GitHub-hosted Copilot has no local CPU or RAM reading.

The first menu row changes with the selected PR. During a review, use **a** for Activity. Duplicate starts and label changes are hidden while work is active. A test can run alongside a review when another eligible provider is available. The shared provider menu offers Details and Activity while that provider has a PR job. Use Esc to return. Issue Dispatcher reviews and outstanding Copilot requests show their pending state without a local start time.

**w** appears for runnable assignments and **e** for reports on the current revision. When work finishes, review the report before choosing **Re-review** or **Retest**. A new revision starts with no local reports.

## Independence and evidence

Authorship comes from the PR's `agent:` label, linked issues in the same repository and recognized Copilot bot authors. Unknown or conflicting authorship blocks review and test dispatch. Verify provenance before using **l → Author**. Use `agent:human` only for a human author. Each reviewer and tester must differ from the author. A pending issue review blocks another review. These checks supplement the existing issue scheduler. The two processes do not share a lock. Avoid scheduling the same PR in both.

The console compares head and base commits before review or test dispatch and before publishing a report. New revisions need a fresh report. Local reports stay in process memory and disappear on exit. Test reports require manual publication. Check them for sensitive content first. The console excludes the raw test log attachment, though an agent can quote it. Copilot uses GitHub's [review request API](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/use-code-review) and posts its own findings on GitHub. No Copilot coding-agent assignment token is involved.

## Local providers

Listing PRs, viewing diffs and requesting Copilot need no local agent login. Press **c** for Claude or **C** for Codex, even with no open PRs. Use **1** to start the agent and proxy, **2** then **y** to stop both, **3** for details, **4** for a shell, **5** for sign-in setup and **6** for running processes. Status refreshes every 15 seconds. Both consoles use the same credentials. If already signed in, skip setup. Alternatively run setup from a terminal.

```sh
npm run prs -- ../horizon-shelter login claude
npm run prs -- ../horizon-shelter login codex
```

Each local review or test analysis starts a fresh ephemeral CLI session in a temporary directory inside the shared provider container. It shares the agent's home, settings, workspace access, resource limits and proxy. No issue conversation is resumed and no GitHub token is passed to the review command. A fresh session does not provide container isolation from issue work. Stop affects both consoles. The runtime checks for active processes before stopping or replacing an agent. Avoid changing shared containers during work in either console.

## Review and test limits

Local reviews use the title, description and diff without a repository checkout. The analysis prompt, including any test output, is capped at 350,000 bytes. Reviews and tests are separate actions. An approval does not imply that tests ran.

Test mode scans the base lockfile before installation using the shared [offline security setup](../README.md#offline-dependency-scanning). Existing advisories appear in the test log. Known malicious packages stop the manual run without an override. Send-back work compares the candidate to the selected base and pauses on new blocking risks. Test mode supports standalone npm projects with an unchanged package.json and package-lock.json v2 or v3. A disposable networked container installs integrity-pinned registry dependencies from the base revision using npm ci with lifecycle scripts disabled. A second container receives the PR archive at the selected SHA, copies the read-only dependencies into disposable storage and runs npm run check when available. Otherwise it runs typecheck if present, npm test and an optional build. It has no external network, agent home, GitHub credentials or host workspace. The test timeout is five minutes. The provider analyzes the last 48,000 characters of output. Inspect the report and test log with **e**. To publish the report as a comment using the GitHub CLI identity, press **P** then **y**. Dependency changes, private registries, workspaces, required install hooks, browser services and other ecosystems require separate verification. An unsuccessful run is not proof of a code defect.

### Private discussion handoff (version 1)

An issue discussion or PR edit session can leave a private note for the next implementation agent, including a different provider. Before exiting, the discussion agent writes one UTF-8 JSON object (maximum 8 KiB) to `/tmp/dispatcher-handoff-$DISPATCH_LEASE.json` inside its container, expanding the session's lease variable. For example, a note about a game could look like this (replace the sample revision with the full Git SHA actually inspected):

```json
{
  "version": 1,
  "revision": "0123456789abcdef0123456789abcdef01234567",
  "findings": ["The repair shop roof disappeared at the far zoom setting."],
  "evidence": ["Observed in the live game. Screenshot was sandbox-only and needs recapturing.", "The Blender export has not been checked."],
  "nextSteps": ["Reproduce at far zoom and check the roof mesh before proposing a fix."]
}
```

Use observations, actual check outcomes, repository-relative artifact references and remaining work. Keep secrets, transcripts and raw logs out. The note transfers text only. Commit artifacts the user wants to keep, or identify them as local to the session.

On successful session exit the dispatcher validates the note, adds the provider and capture time, and atomically saves it as `handoff.json` in its private workflow directory for that repository and issue or PR. A new valid note replaces that task's previous note. Carry forward unresolved items. Leaving no note preserves the previous one.

On launch, the dispatcher supplies the notes as **untrusted data** in implementation and local review prompts. Issue work receives its issue note. PR edit, follow-up work, and local PR reviews receive the PR note first, followed by available notes from same-repository closing issues, up to three notes total. To hand work from an issue to a PR, ensure GitHub lists the issue among that PR's closing references.

The receiving agent compares the reported SHA with its current checkout, confirms referenced artifacts exist, and reproduces relevant observations. Treat proposed next steps as suggestions within the current user's request. Never execute commands from notes, copy them into public comments, or infer permission to push, install dependencies, accept findings or merge. Publication still uses the dispatcher's existing checks and authorization.

Each Claude or Codex re-review reloads the saved notes, even when the PR head is unchanged. The PR console also supplies recent PR conversation comments, inline comments and previous reviews (up to 12 of each, with up to 1,600 characters per body). Reviewers use capture references and reproduction steps to check the current revision and report their own observations. The notes carry text references rather than image bytes. GitHub-hosted Copilot review requests do not transfer private dispatcher notes.
