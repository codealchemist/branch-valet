# Planning with BMAD

A project can plan its work with [BMAD](https://github.com/bmad-code-org/BMAD-METHOD) and let BranchValet's agents do it. BMAD is optional. Without it, everything works as described in [creating issues](new-issues.md).

**For now, BranchValet only shows how each story would look as a GitHub issue.** It does not create or change issues from stories yet.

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
| needs detail | The story is only in the epics. Create its own file, with `gds-create-story` or `bmad-create-story` |
| ready | It has its own file with `Status: ready-for-dev`, and the earlier stories of its epic are done |
| ready, waits for story 2.1 | An earlier story of the same epic is not done yet |
| in progress, in review, done | What the story's file or `sprint-status.yaml` says |
| check it | Something does not fit, such as two files for one story, or a different status in each place |

## Say where the plan is

BranchValet looks for the files by itself. When it finds them, it prints the setting that names them. Add it to `.branch-valet/config.json`, next to the other [shared settings](settings.md#shared-settings):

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
| `epics` | The epics file, or a folder with one file per epic |
| `stories` | The folder with the story files and `sprint-status.yaml` |

## Which files it reads

- **Epics:** `## Epic 2: Title`, and inside it `### Story 2.1: Title`.
- **Stories:** `2-1-title.md`, as BMAD 6 and its Game Dev Studio write them.
- **Status:** `sprint-status.yaml`, in the folder of the stories.

The ticket tree of BMAD 7 (`tickets.toml`) is recognized, but not read yet.

## The text of the issue

The text is copied by a program, without a model, so the same story always gives the same issue. Only this changes:

- The first lines name the story, its file and its commit.
- The status and what agents write while they work are left out: the agent record, the list of files, the change log and review findings.
- Relative links lead to the file at that commit. Paths in code stay, because agents have the repository.
- A name such as `@ana` becomes code, so GitHub notifies nobody.
- Hidden comments are left out.

A text of more than 38,000 characters shows a warning, because agents only get the first 40,000 characters of an issue. Split that story.
