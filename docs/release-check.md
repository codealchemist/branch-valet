# Release check on GitHub

This check has two opposite rules for the pull requests of a project:

- **A release pull request** has to change the version and the changelog, [and nothing else](releases.md#only-the-version-and-the-changelog).
- **Any other pull request** must [leave both alone](releases.md#the-other-pull-requests).

BranchValet checks them before it pushes. This check does the same on GitHub, also for what somebody else pushes. Install it once in each project.

BranchValet adds two files. **You change the settings on GitHub yourself**, as an administrator of the repository:

1. [Check the permissions of BranchValet's token](#1-check-the-token)
2. [Add the two files](#2-add-the-two-files)
3. [Allow the check to run](#3-allow-the-check-to-run), only in a public repository
4. [Merge the pull request](#4-merge-the-pull-request)
5. [Make the check required](#5-make-the-check-required)

## 1. Check the token

BranchValet's token should **not** be able to change workflows. Otherwise, whoever uses it could also change this check. BranchValet asks you before it pushes a workflow file, and a token without the permission makes GitHub refuse it as well.

BranchValet uses `GH_TOKEN`, `GITHUB_TOKEN` or the sign-in of the GitHub CLI. `gh auth status` shows which one.

- **Fine-grained token:** open it on GitHub in **Settings → Developer settings → Personal access tokens → Fine-grained tokens**. **Workflows** must not be among its repository permissions.
- **Classic token, or the sign-in of `gh`:** `gh auth status` lists its scopes. `workflow` must not be there. If it is, use a [fine-grained token](../README.md#agent-configuration) instead.

## 2. Add the two files

Run `branch-valet` in the project and choose **Release check**, or press **r**. It says what it would do, and nothing changes until you choose. The files are `release-guard.mjs`, the same script that BranchValet runs, and `release-guard.yml`, which runs it. Both go in `.github/workflows`.

**With a token without the Workflows permission**, as recommended:

1. Choose **Write the two files into the folder instead**. They are written on the branch that is checked out, so create one first.
2. Commit and push them with your own Git sign-in, and open a pull request. If Git signs in with the same token, GitHub refuses that push too. Then add the files to a new branch on the GitHub website.

**With a token that has it**, choose **Create the pull request**. It has the label `agent:human`, so that an agent can [review it](labels.md#reviews-by-label). If GitHub refuses it because of the token, nothing is pushed and the first way is offered.

The same without the menu:

```bash
branch-valet release --install-check          # opens the pull request
branch-valet release --install-check --here   # writes the files into the folder
```

## 3. Allow the check to run

Only for a **public** repository. The check uses the event `pull_request_target`, which GitHub [blocks by default there](https://github.blog/changelog/2026-11-02-pull_request_target-blocked-by-default-december-2). Allow it for this one file:

1. In the repository, open **Settings**, and under **Actions** choose **Policies**.
2. Create a policy, give it a name such as `Release check` and make it active.
3. Limit it to one workflow file: `.github/workflows/release-guard.yml`. Do not use a pattern such as `*.yml`, which would allow the event in every workflow.
4. Under **Restrict events**, allow only `pull_request_target`.
5. Save it.

GitHub's page about [these policies](https://docs.github.com/en/actions/how-tos/administer/control-workflow-execution) has the details. An organization can have its own policies, which its owners change.

[Why it is safe here](#how-it-works): the check never runs anything of the pull request.

## 4. Merge the pull request

Review and merge it. The check does not run on this pull request, because GitHub takes it from the default branch, where it is not yet.

## 5. Make the check required

Without this step, a failed check is shown but does not prevent the merge.

1. Wait until the check ran once after the merge. Any pull request that is opened or gets a push after it runs the check.
2. Open **Settings → Rules → Rulesets** and the ruleset of the default branch, or create one for it.
3. Turn on the rule that requires status checks to pass, and add `Release check`.
4. Save it. The ruleset must be active.

GitHub only accepts a check that [passed in the last seven days](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks). If it is not offered, open a pull request or push to one.

Pull requests that were already open have no result until their next push. A new title or description runs the check too.

## Updates

Earlier versions of the check only looked at release pull requests. After the update, an open pull request that changes the version or `CHANGELOG.md` fails until you take that out.

After an update of BranchValet, the same option or command brings the two files up to date, or says that they are. An older version of the check used the event `pull_request`. In a public repository, do [step 3](#3-allow-the-check-to-run) before you merge that update.

## How it works

It runs for every pull request, and again after a push or a new title. A release is a pull request from a `release/v` branch of the same repository. One from a fork never counts as a release.

With `pull_request_target`, GitHub takes the workflow from the default branch, and the workflow takes the script from the same commit. So a pull request cannot change its own check. With `pull_request`, it could.

That event is blocked by default because a workflow that runs code of the pull request with it can give away secrets. This one does not check out or run anything of the pull request. It reads its files as data, has read-only permission and uses no secrets.

It does not protect against somebody who can change the default branch or the settings. Require a reviewed pull request for the default branch, without bypass.

## When it does not work

| What you see | What to do |
| --- | --- |
| The check does not run on a pull request, or GitHub says that the event is not allowed | Do [step 3](#3-allow-the-check-to-run), then push to the pull request or edit its title |
| `Release check` is not offered as a required check | It has not run in the last seven days. See [step 5](#5-make-the-check-required) |
| GitHub does not let your token add workflow files | That is the safe setting. [Write the files into the folder](#2-add-the-two-files) |
| The check fails | Its log names the file or value. In a normal pull request, restore `CHANGELOG.md` and the version as they are in the base branch |
