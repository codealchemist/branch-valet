# Console enhancements: follow-up report

Date: 2026-12-22 · Scope: the six items in `todo.md`, plus small navigation fixes · Status: not committed. The working tree also contains the Node 26 and image viewer changes from earlier in the same session.

> **Historical record.** The code has moved on since this report. The GitHub App (`src/pr-app.mjs`) is gone: the host now uses your GitHub CLI token, and agents have no GitHub access. The flow view is **f** in both consoles. For current behavior see the [README](../../README.md) and the [security architecture](../security-architecture.md).

## Goal

Make both consoles straightforward to use and consistent with each other. While several agents work, you should see the whole development process on screen, and you should be able to act at the key steps: security decisions, tests, push and review.

## Order of work

1. Polling refresh (item 6). The screen writer it adds is used by everything after it.
2. Shared flow diagram. Used by the push pipeline and the workflow views.
3. Agent startup animation (item 4).
4. Security review screen (items 1 and 5).
5. Push pipeline (item 3).
6. Edit discussion with direct `gh` access (item 2).

## What changed, item by item

### 6 · Don't redraw unchanged details on poll

- **Problem:** every repaint cleared the whole terminal. Each PR poll also reset the details pane to "Loading details…" until the response arrived.
- **Change:** `screen()` in `src/dashboard.mjs` keeps the previous frame and rewrites only the rows that changed. A poll that changes nothing writes nothing. A spinner frame rewrites one row. Both consoles use it, and it resets after a discussion, shell or sign-in hands the terminal back.
- **PR details:** `details()` in `src/pr-console.mjs` keeps the current data on screen during a poll. It replaces the data and repaints only when the response differs. The Issues console already cached details by `updatedAt`. It now also benefits from the row-level repaint.
- **Tests:** `tests/flow.test.mjs` (screen writer) and `tests/pr.test.mjs` ("polling keeps the selected PR details…").

### 4 · Animation while the review agent starts

- **Both consoles:** the selected PR or issue now shows an animated banner above its details for each active job. It shows the provider, role, current phase and elapsed time, for example `⠋ Claude review · Reviewing diff · 0:42   a Activity`. Job lines at the top of the PR console also animate.
- **New phases:** PR reviews and tests now report phases that were invisible before: `Starting Claude agent` while the container comes up, and `Waiting for claude · <reason>` while the resource scheduler holds the job. `analyze()` in `src/pr-workers.mjs` accepts a stage callback for this.
- **Issues console:** runners record a start time, so work, independent review and discussion show elapsed time.

### 1 + 5 · Interactive security review screen

`src/review-screen.mjs` replaces the old text-only findings view. Both consoles open it with **U** or from the pipeline.

- **Layout:** a title with the target, commit and counts. An optional "Compared with base" line. One changed file per row in the top half, with a ⚑ marker for flagged files and an "analyzed" marker. The bottom half shows that file's findings, any agent analysis and a colored diff.
- **Menu:** the standard menu buttons. Use ←/→ and **Enter**, or the shortcuts:
  - **v**: full-screen diff view.
  - **o**: open the diff in Sublime Text.
  - **i**: choose Claude or Codex for an independent analysis.
  - **f** or **Space**: flag the file.
  - **A**: approve all.
  - **N**: send the flagged files back with optional instructions.
  - **Esc**: decide later.

  Buttons wrap onto a second row so no action is ever hidden.
- **Analysis:** the agent runs in the background through the shared scheduler, with no tools and the findings and diff treated as untrusted data. You can keep reviewing meanwhile. Its result appears under the findings and starts with a one-line verdict (safe, needs changes or unsure).
- **Request changes:** the instructions sent back to the author list the flagged files ("Flagged files: a, b.") followed by your note.
- **Package requests:** they use the same layout. One package per row, the reason and scope below, and the same menu: Continue, Toggle, Approve all, Decide later.
- **Where the data comes from:** `src/review-tools.mjs` reads per-file diffs from the paused checkout in the provider container. It uses the recorded base and commit, and never guesses a base. Analysis goes through `consult()` in `src/pr-workers.mjs`. Opening in Sublime Text is now one shared helper.
- **Grouping:** findings are grouped by file. Script changes go under `package.json`, advisories under `package-lock.json`, hooks under "Git hooks in the checkout", and anything else under "Other findings".
- **Tests:** `tests/review-screen.test.mjs` (new). The existing tests in `tests/approvals.test.mjs` and `tests/advisories.test.mjs` still pass after one wording update.

### 3 · Security check progress and a full check flow

- **Root cause of "stuck at Security scan":** the check had finished. Its result window showed the raw progress log, which ended with the last progress line, so it looked like nothing was happening.
- **Pipeline:** Review update (**u**) now drives a push pipeline in `src/pr-console.mjs`, drawn with the new `src/flow.mjs`:

  ```
   ✓  Security checks   No blocking findings · 0:12
   │
   ⠋  Isolated tests    Running npm test · 0:23
   │
   ○  Push and comment  waiting
  ```

- **Single checks:** **s** and **t** run one check. When it finishes, the console returns to the Review update menu with a message such as `✓ Security checks passed for c0ffee12 · next: t Tests` and a ✓ on the button.
- **Run all:** **P** "Run checks and push" runs security → tests → push and comment. Steps that already passed for this commit are skipped. The menu title summarizes the state: `✓ Security ─ ○ Tests ─ ○ Push`.
- **Halts:** a failure stops at that step. The screen shows the step name, the reason, the last output and **r** Retry. Security findings stop with ⚑ status "needs your decision" and offer **U**. Accepting the findings reruns the security checks and continues the same pipeline. Requesting changes sends the update back to the agent.
- **Esc** hides the pipeline while it keeps running. The banner and job line stay visible, and **p** in Review update (or **u**) reopens it.
- **Progress lines:** the runner (`src/implementation.mjs`) now reports progress for every step, not only security. It prints lines prefixed with `::stage `, which `proposalAction()` in `src/pr-runtime.mjs` forwards as live progress and removes from the result text. Tests report through the existing `runTests` callback. Push reports "Checking PR revision", "Pushing … to …" and "Posting the summary comment".
- **Workflow views:** the old lock animation (`src/security-screen.mjs`) is removed. The workflow views (**g** in Issues, **G** in PRs) now start with the same step diagram for the implementation pipeline: Prepare and security → Implementation → Verification → Publication. A generic hold is attributed to the last recorded step.
- **Tests:** three pipeline tests in `tests/pr-discussion.test.mjs`, plus `tests/flow.test.mjs`.

### 2 · Edit discussion with direct `gh` access

- **Before:** the agent wrote a JSON request file, you pressed Ctrl+], typed `publish` and the host pushed. You found this impractical and error-prone, so it is removed: `src/discussion-publish.mjs` and its tests are deleted.
- **Now:** the PR edit discussion behaves like an issue discussion.
  - The CLI gets `GH_TOKEN`, and the gh credential helper already configured in the provider's home volume.
  - Codex additionally gets network access inside its sandbox and is allowed to see the token variable.
  - When you ask, the agent runs the project checks, commits, pushes with `git push origin HEAD:<branch>` and posts a summary with `gh pr comment`.
  - The prompt forbids force-pushes, other branches, merging, approving, closing and label changes.
- **After the session:** the runner checks the PR head.
  - If the agent pushed everything, the workflow records `Pushed by agent`. The console says `Claude pushed 1a2b3c4d to #12 · r Review · t Test`.
  - If unpushed commits remain on top of the new head, they open in Review update for the pipeline.
  - If the head moved to something the session does not contain, the console stops and asks you to refresh.
- **Ctrl+\\** (image viewer) still works. Ctrl+] now reaches the agent CLI like any other key.

### Small navigation and consistency fixes

- **Same screen in both consoles:** security and package decisions now look and behave the same in both consoles. **U** in the Issues console now says "No undecided request for issue #N" instead of a bare error.
- **Space** flags files in the security list, matching **Space** in the package and label lists.
- **Full-width menus:** decision menus wrap instead of cutting off buttons at narrow widths.
- **README:** the keyboard reference now lists **U**, **u** with **P**, and **g**/**G** for each console.

## Things to check by hand

1. **Restart both providers** from the console (**c**/**C**). The agent image rebuilds with the new `image-preview`, Node 26 base image and guides.
2. **Edit discussion push.** On a test PR, open **D → e**, ask the agent to change something and "update the PR". Check:
   - the push and comment appear on GitHub;
   - the console reports the push;
   - Codex can reach GitHub with `gh` from its sandbox.

   The Codex flags `sandbox_workspace_write.network_access` and `shell_environment_policy.ignore_default_excludes` could not be exercised here.
3. **Security pause.** Trigger a security pause, for example by adding a shell script in a PR edit. Then:
   - Press **U**. Check the file list, the diff, **o** Sublime and **i** analysis.
   - Flag a file and send it back. The agent should receive "Flagged files: …" in its instructions.
4. **Pipeline:** in Review update, press **P** and watch the steps. Then force a test failure and check the halt and **r** Retry.
5. **Polling:** leave a PR selected through a few polls. Nothing should flicker, and the details should keep their scroll position.

## Decisions and risks to review

- **Direct pushes skip the host gate.** Pushes made in an edit discussion skip the host's security checks and isolated tests. The agent is told to run the project checks first, but only the Review update pipeline enforces them. Run **t**/**r** on the new head before merging, or ask the agent to leave commits unpushed when you want the gate. The README's "No unverified branch is published by these launchers" still holds for automated work and **f** fixes, but not for pushes you ask for in a discussion. `docs/security-architecture.md` documents this.
- **Token scope.** The edit discussion uses the same GitHub token as issue discussions (`GH_TOKEN`, `GITHUB_TOKEN` or the gh login). A fine-grained token limited to the repository, as the README recommends, keeps this scoped.
- **Analysis is advisory.** Agent analysis is an untrusted opinion shown next to the evidence. The decision stays yours.
- **Removed views.** The lock animation and the Ctrl+] confirmation flow are removed rather than kept as options, so there is one obvious path for each action.

## Verification run

- `node --test tests/*.test.mjs`: 116 tests, all passing. There are new tests for the flow diagram, screen writer, review screen, review tools, pipeline and polling. The publication tests were removed along with the feature.
- **Hotkey wrapper:** tested outside the sandbox in a pseudo-terminal, with alternate-screen and inline agent CLIs. Ctrl+\\ opens the viewer and Ctrl+] passes through.
- **Not run:** Docker smoke tests (`tools/agent-sandbox/tests/*.sh`, the scheduler smoke test) and a live run of either console against GitHub. Both need Docker, provider sign-in and a TTY with GitHub access.

## Follow-up after code review (same day)

A background review found five issues. You approved fixes for items 1, 2, 4 and 5 and asked for an explanation of item 3.

1. **The Issues console screen could come back garbled** after a container shell, discussion or Claude/Codex setup. Each of those handovers now forces a full repaint when the console returns.
2. **The edit discussion's GitHub access is limited.**
   - The agent now gets a short-lived GitHub App installation token for this repository only, with Contents and Pull requests write access (`agentToken()` in `src/pr-app.mjs`). There is no fallback to your `gh` login, `GH_TOKEN` or `GITHUB_TOKEN`.
   - The token travels on stdin into a private `gh` configuration (`GH_CONFIG_DIR`, mode 700) in the container. That configuration is deleted when the session ends. Codex no longer gets `ignore_default_excludes`, and gets network access only when a token exists.
   - If the App lacks a permission, the session starts without GitHub access. It shows the reason, the prompt tells the agent to commit locally, and unpushed commits open in Review update.
   - After the session, the host scans pushed commits for script, hook and dependency changes. Findings open in a window that offers **D**.
   - **Action needed:** grant the `codealchemist` App **Contents → Read and write** on the target repository and approve the new grant. Protect the default branch: the App token can push to any unprotected branch of the repository.
3. **Lost package request after an agent push: not a real bug.** Explanation:
   - The scenario: the agent pushes commit X, then asks for a new package without making another commit. The review assumed the runner would then reach the "No implementation commit." check, because HEAD equals the pushed head.
   - That cannot happen, because the runner handles the package request first. `inspect()` always pauses on a package request, by throwing an approval request, so the request is saved for **U** before that check runs.
   - After approval, the next edit session installs the packages on top of X as usual.
   - No change was made.
4. **Package and security approvals need an explicit y.** Enter on the confirmation is ignored with "Press y to confirm.", and focus starts on Back.
5. **The issue discussion image viewer could open on the wrong screen.** In issue discussions the wrapper now writes straight to `/dev/tty` (`--tty`), so agent output, screen switches and the viewer reach the terminal in order. This was tested in a pseudo-terminal.

### New: Fix in discussion (D)

Every screen where processing halts for you now offers **D** to open an edit discussion that fixes the problem in place.

- **Security and package decision screen, both consoles:** **D** declines the request with a note and opens an edit discussion with the author's provider.
- **PR push pipeline halt:** **D** opens an edit discussion with the step, reason and last output in `review.json`. The discussion reopens the same checkout, so the agent sees the unpushed commits.
- **PR fix job errors and findings in pushed commits:** the error window offers **D**.
- **Issues console, held issue:** **D** appears in the main menu when no decision is pending. The discussion prompt includes the hold reason, the findings, your instructions and the latest failed verification log. Resume with **w** afterwards.

Tests: 120 pass, including new tests for the scoped token, explicit confirmation, the decision screen's **D** and the pipeline halt handoff.

### Issue discussions use a scoped token too

- **Before:** issue discussions received the host credential: `GH_TOKEN`, `GITHUB_TOKEN` or your `gh` login.
- **Now:** they receive a short-lived GitHub App installation token for the repository only. It can read code and PRs and update issues (`scopes.issue` in `src/pr-app.mjs`). Discussions never push, because the verified work command publishes their changes.
- **No fallback:** if the App lacks a permission, the discussion does not start, and the console names the missing grant. The discussion header shows the access and its expiry time.
- **Action needed:** grant the `codealchemist` App **Issues → Read and write** on the target repository, in addition to Contents and Pull requests.
- **Unchanged:** automated issue work, publication and the separate Auto Send review session still use the host credential.

## GitHub access model (decided 2026-12-22)

**Decision:** you approve and merge every PR yourself. Agents only read GitHub. The host makes every write after its checks, as the `codealchemist` App.

| Who | Access | How |
| --- | --- | --- |
| Agents (issue discussion, issue review, PR edit discussion) | Read: code, issues, PRs of one repository | `agentToken()` in `src/pr-app.mjs`, a 1-hour App token. No fallback: without the App the session doesn't start (edit discussions start without GitHub access). |
| Host processes (both consoles and the runner) | Write: Contents, Issues, Pull requests | `useAppForWrites()` sets `GH_TOKEN` to an App token at startup and renews it every 30 minutes, so `gh` and `git push` act as the App. Never Workflows. |
| App reviews | Comments only | `post()` refuses anything other than `COMMENT`. The recommendation is in the first line (`**Claude review · APPROVE**`), and the row shows advisory OK or advisory fixes. |

What changed in practice:

- **PR edit discussion:** the agent can no longer push. When you ask it to update the PR, it commits and writes `.git/dispatcher-ready`. When the session ends, the console opens Review update and runs the pipeline at once: security checks, then tests, then push and comment. The pushed-commit scan and its window are removed, because the agent cannot push anymore.
- **Issue review (Auto Send):** the review agent ends its final message with a `<<<DISPATCHER REVIEW … DISPATCHER REVIEW>>>` block. The host reads it from the session log and posts it as an advisory comment. When changes are requested, it moves the issue to `status:ready`. A review with no block counts as failed.
- **Issue discussion:** read-only. The agent proposes issue changes as text for you to apply.
- **Fallback:** if the App is missing or lacks a permission, host writes use your own credential (`GH_TOKEN`, `GITHUB_TOKEN` or the `gh` login). The console headers then show `writes personal login`, and the reason appears once.
- **Agent guides** (`tools/agent-sandbox/agents/*.md`) now describe read-only access and the review block.

Action needed:
1. Grant `codealchemist` **Contents**, **Issues** and **Pull requests → Read and write** on the repository, never **Workflows**, and approve the new grant.
2. Protect the default branch with a ruleset: PR required, review required, no bypass.
3. Restart the providers so the image picks up the new agent guides.
4. Note that PRs opened from now on are authored by `codealchemist[bot]`. That's expected: you approve them.

Not yet verified live: App-authored pushes and PRs, the review block from real Claude and Codex runs, and `gh` reads with the read-only token inside the container.

## Manual live test (b)

Optional. Press **b** in Review update to test the commit that passed the checks, or **b** on any open PR from this repository to test its head before you approve it. This covers PRs opened from issue work too.

- **Where it runs:** `src/live-test.mjs` starts a sandbox-image container on an internal Docker network (no internet, read-only root, no capabilities, 1 GB memory). An update is copied with `git archive` from the checked checkout, together with the dependencies the checks installed. A PR head is downloaded and gets its base dependencies, installed without lifecycle scripts. If the PR changes package manifests, the console asks you to use Review update instead.
- **How you reach it:** the console relays a random port on `127.0.0.1` to the dev server on port 4173, with one `docker exec` stream per connection. Docker publishes no port. The console opens the URL in a fresh Chrome, Chromium, Brave or Edge profile with no cookies, extensions or sign-ins. `DISPATCH_LIVE_BROWSER` picks the browser.
- **In the console:** the view shows the progress, the URL and the dev server log. Keys: **o** reopens the browser, **l** refreshes the log, **P** stops the app and runs the push pipeline, **D** stops it and opens an edit discussion, **Esc** stops everything. After the tests pass, the completion message also suggests **b**. One live test runs at a time, and a watchdog removes the containers if the console dies.
- **Verified:** an end-to-end run against the local Docker daemon with a throwaway source repository. The app started in about 3 seconds, parallel requests passed through the relay, and stopping removed the container and network. Unit tests cover browser selection and the console flow.
- **Not verified:** a real Vite app with hot-reload websockets through the relay, and the PR-head path with the dependency builder.
- **Not in the Issues console:** issue work publishes automatically once verified. Its PRs appear in PR Dispatcher, where **b** tests them before you approve.
