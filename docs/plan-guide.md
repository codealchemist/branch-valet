# Starting a project with BMAD

A new project has no issues for the agents yet. This guide takes it from an idea to its first stories with [BMAD](https://github.com/bmad-code-org/BMAD-METHOD), and leaves the rest to [the stories](bmad.md). It is optional: you can also [create issues](new-issues.md) without a plan.

Open it with **b** in the start menu, or with `branch-valet plan`. It needs a folder with Git, so run `git init` in a new one. A repository on GitHub can wait until the end.

**The guide only reads.** It starts no agent and writes nothing in the project. It shows where you are and the text to give to BMAD, and BMAD decides which of its skills to use.

## How it works

1. Answer three questions: what you are going to build, what you have so far and how big it is. They only appear in a project without a plan. One small thing needs no plan, and the guide says so.
2. Follow the next step. Copy its text and paste it into Claude Code or Codex in the folder of the project, or into Claude Duet.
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

## Keys

| Key | What it does |
| --- | --- |
| **c** | Copies the command, or the text for Claude Code |
| **x** | Copies the text for Codex |
| **d** | Copies the text for Claude Duet, which also names the project |
| **o** | Opens the last document, or the pull request to merge |
| **s** | Skips the design |
| **a** | Answers the questions again |
| **r** | Reads the folder and GitHub again |
| **m** | Opens this page |
| **Esc** | Goes back to the menu |

GitHub is read when the guide opens and with **r**. If the default branch or an open pull request already has more of the plan than your folder, the guide says so, so that nobody writes it twice.

## Which BMAD it uses

| Project | Version | Command |
| --- | --- | --- |
| App or service | BMAD 7 | `npx bmad-method install -m method -t claude-code,codex -y` |
| Game | BMAD 6 with Game Dev Studio, which has no version for BMAD 7 yet | `npx bmad-method@6 install --modules bmm,gds --tools claude-code,codex` |

You run the command yourself, in another terminal. If the project already has BMAD, the guide uses that one. BMAD 7 needs [uv](https://docs.astral.sh/uv/), and the guide says when it is missing.

## When the menu shows it

- **First**, in a project without a plan and with hardly any code.
- **Last**, in a project with code, or with a plan that is not finished. Then it shows the next stage.
- **Not at all**, once the stories are there and the project [says that it plans with BMAD](bmad.md#say-where-the-plan-is), or if it chose `"method": "none"` there.

Your answers are kept in `~/.branch-valet/plans` on this computer.
