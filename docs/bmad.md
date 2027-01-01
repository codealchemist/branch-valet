# Planning with BMAD

A project can plan its work with [BMAD](https://github.com/bmad-code-org/BMAD-METHOD) and let BranchValet's agents do it. BMAD is optional. Without it, everything works as described in [creating issues](new-issues.md). If the project has no plan yet, start with the [guide](plan-guide.md).

1. Create the stories with BMAD, for example from Claude Duet, one file for each story, and open a pull request with them.
2. Read them and merge the pull request.
3. [Create the issues](#create-the-issues) of the ready ones, in the console or from Duet.
4. The agents work on them like on any other issue.

**In BMAD 6, what follows is by hand.** BranchValet does not change an issue after it creates it. When a story is done, update its status in the repository and add `status:ready` to the issue of the next one. In [BMAD 7](#issues-of-a-bmad-7-project), GitHub knows the order.

## See the stories

Run these inside the repository:

| Command | What it shows |
| --- | --- |
| `branch-valet stories` | The stories of every epic and their state |
| `branch-valet stories 2.1` | The exact title and text of the issue for story 2.1 |
| `branch-valet stories 2.1 --pr 111` | The same, from pull request 111, before it is merged |

The stories come from GitHub: the default branch, or the pull request that you name. Local changes that are not pushed do not show.

| State | Meaning |
| --- | --- |
| needs detail | The story has no file of its own, or in BMAD 7 the file is not approved. Create it with `gds-create-story` or `bmad-create-story`, or in BMAD 7 with `bmad-agent-po` |
| decide first | Only in BMAD 7. The story [still needs you](#decide-before-the-issue) |
| ready | It has its own file with `Status: ready-for-dev`, or `refined: true` in BMAD 7, and what comes before it is done |
| ready, waits for story 2.1 | In BMAD 6, an earlier story of the same epic is not done yet. In BMAD 7, only what the story or its epic names under `after` counts |
| in progress, in review, done | What the story's file, its result file in BMAD 7 or `sprint-status.yaml` says |
| check it | Something does not fit, such as two files for one story, or a different status in each place. In BMAD 7 also a story that is blocked or has an open question |

## Create the issues

A BMAD 6 project has to [say that it plans with BMAD](#say-where-the-plan-is). With [BMAD 7](#issues-of-a-bmad-7-project) that is not necessary. The Issues console then has a fourth view, **Stories**, on **4**. It lists the stories of the default branch by epic, with their state and their issue, and shows the exact text below. It reads GitHub again every 5 minutes, and with **r**.

| Key | What it does |
| --- | --- |
| **Space** | Selects a story, or takes it off the selection |
| **p** | Creates the issues of the selected stories, or of the one under the cursor. It asks for the [type](#the-type-of-change) of a story that does not say it, then shows the titles and labels and asks |
| **o** | Opens the issue on GitHub, or the story if it has none |
| **U** | Decides on private data that held back an issue |

- **Only stories with their own approved file can be published**: `Status: ready-for-dev`, or `refined: true` in BMAD 7.
- **Only the next story of each epic gets `status:ready`**, except [in BMAD 7](#issues-of-a-bmad-7-project). The others only have their type, and their text ends with "Depends on #" and the issue before them. With [Auto Send](../README.md) on, an agent starts on what has `status:ready`.
- **No agent label.** Agent Routing chooses the agent and the level.
- **In order.** A story cannot be published before the one that comes first in its epic.
- **Private data is checked first**, as in every issue that BranchValet creates. If you reject a finding, no issue is created: correct the story in its file.
- **Never twice.** The first line of the issue is hidden and names the story. BranchValet looks for it in all issues, open and closed, right before it creates one, so an interrupted run can be repeated. To publish a story again, close its issue and delete that line. Only issues by people who [can take part](security-architecture.md#who-can-take-part) count.
- **If two people publish the same story in the same second**, both issues can be created. The story then shows "Check it".

From Duet, ask it to publish the ready stories. It needs [the session](duet-connection.md#turn-on-the-session), an open Issues console and [the button](duet-connection.md#the-confirmation-button).

A story whose text changed after its issue was created shows "Issue differs from the story", and so does an issue that somebody edited.

## Issues of a BMAD 7 project

A repository counts as BMAD 7 when its default branch has the developer agent (`bmad-agent-dev`) and the scripts that it uses. BranchValet then creates the same issues as Sofia (`bmad-agent-po`) does with BMAD's own GitHub tracker:

| In BMAD | On GitHub |
| --- | --- |
| Epic | An issue with `epic`. BranchValet creates it with the first of its stories. **No agent ever starts on it**, and you close it when all of it is done |
| Story, bug or spike | A sub-issue of its epic, with `story`, `bug` or `spike` |
| Initiative | A milestone on the epic and its stories |
| `after` | "Blocked by" on the issue |
| `hitl: true` | `hitl`. The story says [what the person does](#decide-before-the-issue). It gets no `status:ready`, so no agent starts. If you add that label and press **w**, the console asks you once more |
| `risk` | `risk:low`, `risk:medium` or `risk:high`. Agent Routing reads it |
| Status | `backlog`, `in-progress` and `review`. A closed issue is done, and one closed as not planned is dropped. See [the labels](labels.md#labels-of-a-bmad-7-project) |

- **The order is on GitHub.** Every approved story that is not `hitl` gets `status:ready`, also one that waits. No agent starts on it until all the issues that block it are closed. While GitHub does not say which ones do, nothing starts by itself.
- **After an epic** means after its issue is closed, so close it to let the next epic start.
- **The status comes last.** If the connection fails halfway, the issue has no status, so nothing starts on it. The story shows "Issue not finished", and **p** completes it.

**Only one of the two creates the issues.** BranchValet does when BMAD keeps its tickets as files, which is the default (`store = "repo"`). If `_bmad/custom/ticketing-store-config.toml` says `github`, Sofia does, and the Stories view only shows the issues that the files name in `tracker_id`. With another store, such as Jira, the stories have no issue here.

## Decide before the issue

In a BMAD 7 project, a story gets its issue only when everything that you must decide, approve or do before the build is settled. After that nobody asks you for it. Until then it shows "Decide first", with the open point in full.

In **Stories**, highlight **Decide first**, press **d**, and choose an enabled discussion agent. Claude, Codex, Grok and Ollama use the same BMAD product owner workflow. Discuss the open points and have the agent record the agreed decisions in the selected story. Exit the session to bring its changes into your local checkout. If the patch cannot be applied, the console shows where it was saved.

Review and merge the story changes, then press **r** in Stories. When the story is ready, press **p** to preview its GitHub issue and **y** to create it. The ticket store, dependency and privacy rules above still apply.

BranchValet reads these lines in the story:

| Line | Meaning |
| --- | --- |
| `Unknown: ...` | A question without an answer. BMAD does not start on it either, and the story shows "Check it" |
| `Person's step (before): ...` | Something that you approve or do first, such as a list of assets or an account. No issue yet |
| `Person's step (after): ...` | Something that is only possible with the finished work, such as reading its report. It does not hold the issue back. You see it before you create the issue, and again in the issue |
| `Decision: 2026-12-30, ...` | Your answer. It replaces the line that was open |

What you approve goes in the line itself or in a list below it, not only as the name of a file:

```
- **Person's step (before):** approve the assets of the welcome screen:
  - Nature Kit, by Kenney, CC0: grass, rocks and bushes
  - Nunito, SIL Open Font License: labels
```

- **The checkpoints of `tickets.toml` count too.** With `plan_checkpoint = true`, the story waits for a line such as `Decision: 2026-12-30, plan checkpoint approved`. `done_checkpoint = true` is for you after the build.
- **You answer while you plan**, for example in Claude Duet with Sofia (`bmad-agent-po`), and the answers go into the pull request with the story. If something is still open later, [BranchValet hands each point to Duet](duet-connection.md#what-a-story-needs-from-you), to settle it with you there. The Stories discussion can also update the local story file.
- **Nobody has to remember it.** Creating issues always goes through this check, from the console and from Duet. It is plain code that reads these lines and flags, without an agent.
- **It is checked again when the work starts.** An agent does not start on a story with an open `before` step or question, also when its issue was created in another way.
- **A story with `hitl: true` must say what for.** If nothing is left for you, set `hitl: false`, and it starts like any other.
- **Other sentences only give a warning.** When the text says something like "approved before the build" without such a line, you see it before you create the issue. This looks for English words and can miss some, so the lines above are what counts.

To have Sofia always ask, add this to `_bmad/custom/bmad-agent-po.toml`:

```toml
[agent]
persistent_facts = [
  "Before you set refined: true on a story, ask the user every decision, approval and personal step it needs, one by one, and show in the chat exactly what is approved: the full list, text or picture, never only a file name. Write each answer in Notes as a dated Decision: line, and correct any document that still says it waits for approval.",
  "What the user has not settled stays in the story as 'Person's step (before): ...' with the full content to approve, or as 'Unknown: ...' for an open question. What is only possible with the finished work is 'Person's step (after): ...'. Never leave an approval only in other sentences. Set hitl: true only while the story has a Person's step. When the user approved the plan of an entry with plan_checkpoint, write 'Decision: <date>, plan checkpoint approved' in the story.",
]
```

## Amelia builds the issues

In a BMAD 7 project, the agent that BranchValet starts on an issue works as Amelia (`bmad-agent-dev`), BMAD's developer agent. Claude and Codex both do. The records of the work then stay in BMAD's format, where its other agents look for them.

1. BranchValet finds the story of the issue on the default branch. It must be approved there (`refined: true`). If it is missing, changed its number or is not approved, the work stops and says so. It never builds from the issue alone instead.
2. Amelia builds from the file of the story. The text and the comments of the issue are only context.
3. Amelia reviews the change, writes `<story>-result.md` beside the story and commits it with the code. The file has the proof for each requirement, the review and the number of the issue, as `issue: 12`. It has no number of a pull request.
4. BranchValet checks that file. If something is missing, Amelia gets one more turn, and after that the work stops.
5. Privacy, Security, the tests, the pull request and the review by the other agent follow as always.

- **The status in the file stays `built`.** Merging does not change it to `done`, because Amelia refuses to correct a story that is done. The Stories view shows a story as done once it is built and its issue is closed.
- **If Amelia stops as blocked**, nothing is published, the work is kept, and the issue shows the reason.
- **Corrections** after a review or a failed test update the same file.
- **An issue without a story** also goes through Amelia, who works from its text and writes `issue-<number>-result.md` in BMAD's output folder.
- **BranchValet's rules win:** new packages wait for your approval, the changelog and the version are left alone, and Amelia never pushes.
- **Amelia's own review is `low`**, because another agent reviews the pull request too. To change it, set `review` under `[workflow]` in `_bmad/custom/bmad-agent-dev.toml`.
- **GitHub Copilot** does not work with Amelia, so the console does not give it the issue of a story.

BMAD's scripts only run inside the agent container, never on your computer. A change to `_bmad` or to the skills of the agents always goes to the Security review, because later work follows them.

To keep BMAD in the repository but build without Amelia and with BranchValet's own labels, set `"method": "none"` as below.

## Say where the plan is

The commands above look for the files by themselves, and in a BMAD 7 project the view does too. It needs this setting for BMAD 6, and for a project with several plans. `branch-valet stories` prints the one for your project when it finds the files. Add it to `.branch-valet/config.json`, next to the other [shared settings](settings.md#shared-settings), and open the console again:

```json
{
  "planning": {
    "method": "bmad",
    "epics": "docs/gdd/epics.md",
    "stories": "_bmad-output/implementation-artifacts"
  }
}
```

| Setting | Meaning |
| --- | --- |
| `method` | `bmad`, or `none` for a project that has BMAD installed but does not plan with it |
| `epics` | The epics file, or a folder with one file per epic. In BMAD 7, the folder of the initiative or the epic |
| `stories` | The folder with the story files and `sprint-status.yaml` |

## Which files it reads

BMAD 6 and its Game Dev Studio:

- **Epics:** `## Epic 2: Title`, and inside it `### Story 2.1: Title`.
- **Stories:** `2-1-title.md`.
- **Status:** `sprint-status.yaml`, in the folder of the stories.

BMAD 7, which keeps the plan in one folder such as `_bmad-output/initiative-shop`:

- **Order:** `tickets/tickets.toml`, with the epics of an initiative or the stories of an epic.
- **Stories:** `story-title.md`, and also `bug-` and `spike-` files. Story 3 of epic 2 is 2.3. An epic without an initiative counts as epic 1.
- **Status:** the result file next to the story, such as `story-title-result.md`.

**One plan at a time.** With several plans in the repository, name the folder of one as `epics`. The number of a story can repeat in another plan, so an issue only counts for the plan that its story comes from.

## The type of change

The [type](labels.md#types-of-change) of a story becomes the `type:` label of its issue, and later its section of the changelog. Decide it when you write the story: `feature`, `fix`, `refactor`, `docs` or `chore`.

In BMAD 6, add a line under the status of the story:

```
Status: ready-for-dev
Change: feature
```

In BMAD 7, add `change: feature` to the first lines of the story or to its entry in `tickets.toml`. The field is not called `type`, because BMAD 7 uses that one for `story`, `bug` and `spike`. A `bug` without a `change` counts as a fix.

Few stories need `Release:` too, with `major`, `minor`, `patch` or `none`. It becomes a `release:` label and only changes [how much the version goes up](releases.md#how-the-version-is-chosen).

**A story that does not say its type is not guessed.** The console asks you when you create its issue, and Claude Duet gets one request per type to choose from. An unknown value shows as "check it".

To have BMAD write the line by itself, ask for it in the instructions that its agents always read, for example: "Every story says its type of change under its status: Change: feature, fix, refactor, docs or chore."

## The text of the issue

The text is copied by a program, without a model, so the same story always gives the same issue. Only this changes:

- The first lines name the story, its file and its commit.
- The status and what agents write while they work are left out: the agent record, the list of files, the change log and review findings.
- Relative links lead to the file at that commit. Paths in code stay, because agents have the repository.
- A name such as `@ana` becomes code, so GitHub notifies nobody.
- Hidden comments are left out.

A text of more than 38,000 characters shows a warning, because agents only get the first 40,000 characters of an issue. Split that story.
