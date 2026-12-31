# Releases

BranchValet prepares a release as a pull request with the new version and the changelog. You approve it by merging. After the merge, it tags the version and creates the GitHub release. **It never merges and never deploys.** Deploying to production stays a step that you do by hand.

It works the same in every project with a `package.json` and a version such as `1.4.0`.

## Make a release

1. In the Issues console, press **3** to open the [releases](#the-release-view), then **w**, and choose Claude or Codex. You can also ask Claude Duet for `release`, or use the [command](#from-the-command-line).
2. The agent reads what was merged since the last version, and BranchValet opens the pull request. You see each step as it happens. It goes on if you quit the console.
3. The other agent [reviews it](#the-review-by-the-other-agent), if Auto Send is on. Then read the pull request on GitHub. Edit the changelog there if you want other words, or [change the version](#change-the-version).
4. Merge it. An open Issues console tags the merge commit and creates the GitHub release on its next poll. If none is open, that happens when you open one.
5. Deploy when you decide to.

**If more is merged before you approve**, the console updates the same pull request, five minutes after the last merge. It asks the agent only about what is new. While BranchValet is paused, it waits.

## The release view

**3** opens it from the issues and the pull requests. **1** goes to the issues and **2** to the pull requests. The numbers are on the first line of the three views, and the menus at the bottom do not repeat them. Next to each name is a count, such as `[1] Issues (12)`: the open issues, the open pull requests, and all releases of the list, the open one included. The releases are read when the console starts, every ten minutes and after a release run. Inside an open menu or the version selector, a number belongs to that menu. Each view keeps its place. **Esc** returns to the one you came from.

The first row is the release that is open now, or the next one if none is open. Its state says who has the next move, such as `Open · waits for your review`. The published releases and the version tags of GitHub follow, newest first.

Below the list is the selected release:

- **The open one** shows its steps, from finding the merged changes to your deploy. While it runs, a fixed **Now** line has the agent, the step and the time, with the container under it, and the notes appear as the agent writes them. If it stopped, the reason is there too.
- **An earlier one** shows its notes, date, commit and pull request. For releases prepared since this view exists, it also has the agent and how each step went, on this computer only.

| Key | What it does |
| --- | --- |
| **↑** / **↓** | Choose a release. **z** gives the arrows to the pane below, and **PgUp** / **PgDn** and the wheel scroll it |
| **w** | Prepare the release, bring the open one up to date or try again. Then **1** for Claude or **2** for Codex. An agent that cannot work now says why |
| **e** | Rewrite with the review: write the texts again that a [review](#the-review-by-the-other-agent) asks to change |
| **v** | [Change the version](#change-the-version) of the open release |
| **T** | [Confirm or change the types](#pull-requests-without-a-type) that nobody gave. Only shown when there are any |
| **s** | Stop, after **y**. Possible until the pull request is written. Finished notes are kept |
| **t** | Tag a merged release that [was held](#when-it-stops) |
| **n** | Switch between steps and notes |
| **o** | Open the pull request or the release on GitHub |
| **f** | Full screen |
| **a** | [Agents](../README.md#agents), as in the issues |
| **r** | Read the releases from GitHub again |

Updates and corrections that start by themselves use the agent of the `agent:` label on the pull request, or else the one of the last time. **To give the release to the other agent**, change that label on GitHub, or press **w** and choose it.

The header of the issues and of the releases has one line for each agent that BranchValet runs for this repository, with its container: work on issues and pull requests, releases, the choice of an agent and drafts of new issues. **g** goes to it. On a narrow terminal the container is left out first. The pull requests keep the number of agents, and **J** shows the jobs.

## What the pull request changes

Only `package.json`, `package-lock.json` and `CHANGELOG.md`, which is [checked](#only-the-version-and-the-changelog). The changelog gets one entry above the older ones, with:

- A short summary of the whole release, first.
- Every merged pull request, with its related issues and one sentence on what it changed, under **Breaking changes**, **Features**, **Fixes** or **Maintenance**.
- The commits that reached the base branch without a pull request, under **Other commits**.

The list and its links come from Git and GitHub. The agent only writes the summary and the sentences.

## The review by the other agent

When the pull request is ready, BranchValet puts two labels on it: `agent:` with the agent that prepared it, and `reviewer:` with the other one. If you change `agent:`, that agent makes the next update or correction, and then the other one becomes the reviewer, also when both labels named the same agent. **With Auto Send on, that agent then reviews the release** and posts the result on GitHub, as for any [review by label](labels.md#reviews-by-label). With Auto Send off, start it with **v** on the pull request. You still approve by merging.

The program already checks that [only the version and the changelog](#only-the-version-and-the-changelog) change. So the review compares the texts with what was merged: whether each line is true and clear, the summary fits, each pull request is in the right section, and the version is right. It gets the text and the changes of each pull request, cut to a fixed size, and has no tools. It needs what the last update saved on this computer. If that is missing, **w** in the releases saves it.

- **Each version of the texts is reviewed once.** Another number alone starts no new review. After an update, only the pull requests that are new or have another line are compared again.
- **If you take the `reviewer:` label off, it stays off** for this release.
- With only one of Claude and Codex [in use](settings.md#personal-settings), there is no review by an agent.

**If a review asks for changes, the agent of the `agent:` label corrects them by itself**, with Auto Send on. It rewrites only the pull requests that the review names, and the summary. Your own review counts too, and so do comments on a line. For plain comments on the pull request, add the label [`review:changes-requested`](labels.md#requesting-changes). Text by people [without a role in the repository](security-architecture.md#who-can-take-part) is ignored. The changes go through the same checks as any update, and then the other agent reviews the new texts.

In the steps, **Code review** and **Fixes after review** have one line each, however often they happen:

```
 ✓  Code review ×2          Codex · nothing to change · Dec 29 17:05, 17:31
 │
 ✓  Fixes after review      Claude · Dec 29 17:18
```

The number says how many times, and the dates when each one ended, with reviews by people included. With less room, the oldest dates are left out first, and the number always stays.

**After two rounds it is your turn.** The texts of the second correction are not reviewed again by an agent, so that the two do not go on without end. The list of releases and **Changes requested** in the pull requests say so. Read them, or press **e** to start again from the first round. The setting `reviewRounds` in your [personal settings](settings.md#personal-settings) changes the number, and `0` leaves every correction to you.

Agents never edit the release branch directly, because the next update replaces what they commit. That is why **R** does not send a release pull request back to its agent. In the [pull requests](pr-dispatcher.md), **Changes requested** shows how far the correction is, and the last line says when to go to the releases with **3** and press **e**.

### When only a label can change it

A `type:` label, on the pull request or its issue, or a commit type decides the section of a change, and no agent changes that. The reviewer knows which sections are set that way. It asks for no changes because of them, and writes a line for you instead. If another review asks for such a change anyway, the writer corrects the rest.

The release then shows **needs a label from you**, with the pull request, the label that it needs and the one that decides now. Press **T**, and then **y** to write the label and update the release. If you choose the type that it has now, it stays, and no review asks you again. In the pull requests, press **3** first.

### When an agent reaches its usage limit

The work of a release does not wait for a usage limit while another agent can do it:

- **Preparing, updating and correcting** go to the other agent, also in the middle of the work. Notes that were written stay. The `agent:` label then names who did it, and the release view says why. It stays that way until you change it. An agent that you pick with **w** is not replaced before the start.
- **The review waits for the reset**, because the only agent left wrote the texts. You can merge without it.
- **If no agent is available**, the labels stay and the release says until when. With Auto Send on, an open release goes on by itself when the first agent is back. If an agent did not say when that is, it is tried again after an hour. This does not use up a round.

An agent whose slots are all in use only makes the work wait in line. If its container is stopped or it is not signed in, the work waits for you.

## How the version is chosen

Each pull request has a [type](labels.md#types-of-change): feature, fix, refactor, docs or chore. The type gives its section of the changelog. The first of these that says something decides:

1. A `type:` label on the pull request.
2. A `type:` label on its issue.
3. A commit type such as `feat:` or `fix:` in its title, or in all its commits.
4. An older label on either of them, such as `bug`, `cleanup` or `enhancement`.
5. If nothing says it, the agent [proposes a type](#pull-requests-without-a-type).

The type also gives the level: a feature is minor, a fix is patch, and the others raise nothing. Three things change the level without changing the section:

- **A `release:` label**, on the pull request or on its issue. `release:none` lists it without counting it.
- **A breaking change**, marked with `release:major`, `feat!:` or `BREAKING CHANGE:`, also in only one commit. It is major and goes under **Breaking changes**.
- **A label of the project** that its settings give a level, if there is no commit type.

The highest level decides the version. If everything that was merged raises nothing, such as only docs and chores, no release is prepared. A `release:patch` label on one of the pull requests is enough to make one. A commit without a pull request or a type counts as patch. Before `1.0.0`, a breaking change raises the minor number.

### Pull requests without a type

**They do not stop the release.** The agent that writes the notes proposes a type from the changes, and the pull request goes to that section. The release view lists them above the steps, such as `No type: #108 (docs?), #109 (chore?)`. The release pull request on GitHub does not mention it, and the agent that reviews the release is told which types were proposed, to check them.

Press **T** to confirm or change them: the key of each pull request goes to the next type, and **y** writes them all as labels and updates the release. A type that somebody set meanwhile stays.

### What the agent cannot change

**The agent never overrules a label or a commit type.** If it finds a breaking change that is labelled as something smaller, the console says so when the pull request is ready, and you decide. The pull request itself does not discuss levels.

### Change the version

Put `release:major`, `release:minor` or `release:patch` on the release pull request. An open console updates it after five minutes. To do it at once, press **3**, then **w**. The branch keeps its first name, such as `release/v1.0.1`, but the version, the title and the changelog change.

**To set an exact version**, for example because you already published `1.2.0` by hand, press **3**, then **v**. **←** and **→** choose Major, Minor or Patch, **↑** and **↓** raise or lower it, and digits set it. A higher Major or Minor sets the numbers to its right to 0. Nothing changes until **Enter**, and **Esc** leaves it as it was. It takes seconds, because **only the number changes**: in the two npm files, in the heading of the changelog and in the title and text of the pull request. No agent and no tests run, and your CI still runs on the pull request. The push keeps its automatic privacy check. Later updates keep your version, also with a `release:` label. **c** goes back to the calculated one. The version must be higher than the one in `package.json` on the base branch, and its tag must not exist yet. Only the open release can change. Once it is merged, its version stays.

A pull request that was merged after the last update does not come in with a version change. The console adds it with the next update, five minutes after the last merge, or at once with **w**. That update asks the agent about the new pull requests, runs the tests and keeps your version.

The release still lists everything merged since the last known version. If you published by hand from an older commit, what was merged after it is listed under your version too.

### Where a release starts

At the tag of the current version, such as `v1.0.0`. Without that tag, at the commit that set the version in `package.json`. The first release of a project therefore needs no setup.

## Checks

Before anything is pushed:

- `npm version` runs in an empty folder with only the two npm files and without their scripts. The release stops if anything but the version changes.
- The release commit is compared with the base branch, to see that [only the version and the changelog](#only-the-version-and-the-changelog) change. A version change is checked too.
- The [privacy check](../README.md#privacy-check) reads the texts and the commit. A private value in a text of the agent becomes `[removed]`. Anything else that it finds stops the release. If it is fine, allow it in `.branch-valet/privacy.json`.
- The project's own `check` or `test` script runs in the isolated container, as for any other work. A failure stops the release. Without such a script or a `package-lock.json`, the pull request says that nothing was run.

### Only the version and the changelog

A release has to change both, and nothing else. Any other pull request must [leave them alone](#the-other-pull-requests).

A release pull request passes only if all of this is true:

- No other file than `CHANGELOG.md`, `package.json` and `package-lock.json` changes, and none of them changes its file mode.
- `package.json` is the same without its `version`.
- `package-lock.json` is the same without the version of the project, so a new or updated dependency fails.
- `CHANGELOG.md` only gains one new entry, above the others. You can edit that entry as you like, but the older ones and the introduction stay as they are.
- The version is higher than before, and the same in both npm files, the changelog and the title of the pull request.

BranchValet checks this before each push. **To check it on GitHub too**, also after someone else pushes to the pull request, install the [release check](release-check.md) once in each project. It needs a few changes in the settings of the repository. Preparing releases needs no installation, only this check does.

### The other pull requests

Only a release changes the version and the changelog. In any other pull request, BranchValet does not publish work that:

- changes the version in `package.json`, or the one of the project in `package-lock.json`,
- or adds, changes or deletes `CHANGELOG.md`.

The agents know the rule. If one forgets it, it gets one more turn to restore them. If they are still changed, the work stops with the reason and nothing is pushed. New or updated dependencies are fine, and so is a lockfile that takes the version that `package.json` already had. A project without a version can get its first one.

A pull request that merged the base branch passes, because only its own changes count.

### Agent and data

The agent has no tools and no GitHub access. It gets the pull requests, their issue labels and their changes, cut to a fixed size, as untrusted data. The text of authors [without a role in the repository](security-architecture.md#who-can-take-part) is left out.

## When it stops

| Message | What to do |
| --- | --- |
| The release pull request has commits that BranchValet did not make | You or someone else edited it, so it is not updated. Merge it as it is, or replace those commits with `--prepare --replace` |
| The version was not tagged, because a pull request was merged before it and is not in its changelog | Something was merged between the last update and your merge. Press **3**, then **t**, to tag it and add those pull requests to the notes on GitHub. Duet offers the same as `release-tag`, with a confirmation button |
| The tag already exists on another commit | A tag is never moved. Find out where it comes from, and delete it yourself if it is wrong |
| The release would change more than the version and the changelog | The message names the file or value. Nothing was pushed. Fix the base branch if the cause is there, for example a `package-lock.json` that is not valid, and prepare the release again |
| The checks of the project failed | Fix them on the base branch with a normal pull request, then prepare the release again |

A failed step is not repeated by itself. Press **3** to see why it stopped and try again. The answers of the agent are kept, so a second try does not ask for them again.

If you close the release pull request without merging it, BranchValet forgets it. The next one takes the version that fits by then.

## Settings of a project

All are optional, in `.branch-valet/release.json` on the base branch:

```json
{
  "labels": {"balance": "minor"},
  "breaking": "a saved game of an earlier version no longer loads",
  "deploy": "npm run deploy",
  "start": "3a7ee4d"
}
```

| Setting | Meaning |
| --- | --- |
| `labels` | Levels for more labels of issues and pull requests, or other levels for the usual ones |
| `breaking` | What a breaking change is in this project, in one line for the agent. Without it: an incompatible change for the people who use it |
| `deploy` | The command that BranchValet reminds you of after the tag. It never runs it |
| `start` | The commit where the first release starts, if there is no tag and the version was set too early or too late |

## From the command line

```bash
branch-valet release              # Show the next version and why. Writes nothing
branch-valet release --prepare    # Open or update the release pull request
branch-valet release --prepare --version 1.2.0    # Same, with this exact version
branch-valet release --prepare --rewrite    # Write the texts again that a review asks to change
branch-valet release --finish     # Tag and release a merged one
```

`--agent codex` uses Codex instead of Claude. `--install-check` adds the [check for GitHub](#only-the-version-and-the-changelog). `--finish --anyway` tags although pull requests are missing from the changelog.

## Limits

- Projects with several packages (npm workspaces) and versions such as `1.0.0-beta.1` are not supported yet.
- If merging to the base branch already publishes your site, for example through an automatic deploy at your host, merging the release pull request does that too. BranchValet cannot see it. Check it in the settings of your host.
- Repositories without a rule for tags let anyone with write access move them. A GitHub ruleset for `v*` prevents that.
