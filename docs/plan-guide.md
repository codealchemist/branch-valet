# Starting a project with BMAD

A new project has no issues for the agents yet. This guide takes it from an idea to its first stories with [BMAD](https://github.com/bmad-code-org/BMAD-METHOD), and leaves the rest to [the stories](bmad.md). It is optional: you can also [create issues](new-issues.md) without a plan.

Open it with **b** in the start menu, or with `branch-valet plan`. It needs a folder with Git, so run `git init` in a new one. A repository on GitHub can wait until the end.

It starts no agent. It shows where you are, installs BMAD after you confirm, and gives you the next request for BMAD. BMAD decides which of its skills to use.

## How it works

1. Answer three questions: what you are going to build, what you have so far and how big it is. They only appear in a project without a plan. One small thing needs no plan, and the guide says so.
2. Choose an action from the menu at the bottom of the guide. If BMAD is not installed, choose **Install BMAD**, then choose to continue on the current branch or create/switch to **bmad-setup** for a separate pull request. The guide runs the installer in the project folder and refreshes when it finishes. For later steps, choose a copy action and paste the request into Claude Code or Codex in the project folder, or into Claude Duet.
3. Work with BMAD there. The guide looks at the folder every 5 seconds and moves on when a document is finished.
4. When the stories are on GitHub, create their issues from Duet or in the Issues console.

| Stage | It is done when the project has |
| --- | --- |
| BMAD | The skills of BMAD, and in BMAD 7 also its `_bmad` folder |
| Idea | A brief, research or a brainstorming document |
| Requirements | A PRD, a GDD or the document of a BMAD 7 initiative or epic |
| Design (optional) | An architecture, UX or narrative document |
| Epics | Epics with stories |
| Stories | A story with [enough detail](bmad.md#see-the-stories) for an agent |
| On GitHub | That story on the default branch |

A document that says it is a draft does not finish its stage. A stage that you left out shows as skipped once a later one is there.

The documents count inside `_bmad-output`. In other folders only `brief.md`, `prd.md`, `gdd.md` and the [files of the epics and stories](bmad.md#which-files-it-reads) do, because names such as `architecture.md` are common in any project.

## Menu

Use **↑/↓** to move through the actions and **Enter** to choose one. Press **Esc** to return to the start menu.

GitHub is read when the guide opens and when you choose **Refresh**. If the default branch or an open pull request already has more of the plan than your folder, the guide says so, so that nobody writes it twice.

## Which BMAD it uses

| Project | Version | Modules |
| --- | --- | --- |
| App or service | BMAD 7 | Method and Creative |
| Game | BMAD 6 with Game Dev Studio, which has no version for BMAD 7 yet | BMM and GDS |

The guide picks the version based on the project and runs its installer with `npx` after confirmation. If you choose **bmad-setup**, it creates or switches to that branch first. Commit and push the installed files yourself to open a pull request. If the project already has BMAD, the guide uses that one. `uv` is not required for installation.

## When the menu shows it

- **First**, in a project without a plan and with hardly any code.
- **Last**, in a project with code, or with a plan that is not finished. Then it shows the next stage.
- **Not at all**, once the stories are there and the project [says that it plans with BMAD](bmad.md#say-where-the-plan-is), or if it chose `"method": "none"` there.

Your answers are kept in `~/.branch-valet/plans` on this computer.
