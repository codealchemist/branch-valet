# The branch-valet command

Run `branch-valet` inside any folder of a repository. It finds the repository, also from a subfolder or a worktree, and opens the start menu. No path is needed. To name another folder, use `branch-valet -C <folder>`.

| Command | What it does | Needs a repository |
| --- | --- | --- |
| `branch-valet` | Opens the start menu | For the Issues console and the release check |
| `branch-valet issues` | Opens the [Issues console](../README.md) | Yes |
| `branch-valet dashboard` | Opens the [dashboard](terminal-dashboard.md) | No |
| `branch-valet duet [alerts\|scheduled\|clean]` | Opens the [Claude Duet connector](duet-connection.md), or tries its alerts, the text for a scheduled task, or deletes its session | No |
| `branch-valet duet-labels on\|off owner/name` | Turns the [state labels](labels.md#state-labels-for-claude-duet) of a repository on or off | No |
| `branch-valet setup` | Checks what is installed, changes the agents and [signs in](first-run.md) | Only for the labels |
| `branch-valet release [options]` | Prepares or finishes a [release](releases.md) | Yes |
| `branch-valet release-check` | Adds the [release check](release-check.md) to the project | Yes |
| `branch-valet plan` | Guides a new project [from an idea to its first stories](plan-guide.md) with BMAD | Optional |
| `branch-valet stories [number] [--pr N]` | Shows the [BMAD stories](bmad.md), and the GitHub issue of one | Yes |
| `branch-valet labels` | Moves the open issues to the [labels of BMAD 7](labels.md#labels-of-a-bmad-7-project), after you confirm | Yes |
| `branch-valet logs <PR>` | Shows the [log of a pull request](pr-dispatcher.md) | Yes |
| `branch-valet routing` | Shows how the [choice of agent and level](labels.md#who-chooses-the-agent-and-the-level) worked out | Yes |
| `branch-valet usage [days] [--text]` | Shows the [usage of the agents](usage-page.md) | No |
| `branch-valet system` | Shows the state of the computer and the last [system failures](system-failures.md) | No |
| `branch-valet export [owner/name ...]` | Rebuilds the [data for a dashboard](dashboard-export.md) | No |
| `branch-valet cleanup [--list]` | Removes [Docker leftovers](../README.md#docker-cleanup), or only lists them | No |
| `branch-valet security-setup` | Downloads the security tools and their database | No |
| `branch-valet security-update` | Downloads the newest [security database](../README.md#offline-dependency-scanning) | No |
| `branch-valet migrate` | Copies the data of [Issue Dispatcher](migration.md), the old name | No |
| `branch-valet update` | Installs the [newest version](updates.md#new-versions-of-branchvalet) | No |

`branch-valet --help` shows this list, and `branch-valet --version` the version.

## Which repository it uses

The GitHub CLI says which GitHub repository a folder belongs to. When a folder has several remotes, such as a fork and its original, `gh` decides. Run `gh repo view` in the folder to see its answer, and `gh repo set-default` to change it.

BranchValet stops with the reason when there is no repository on GitHub, when your account cannot open it, or when GitHub does not answer.

## Data that every copy shares

BranchValet keeps its data in `~/.branch-valet` and in Docker, not in the program's folder. A copy installed with npm and a [checkout](development.md) of the same version share settings, sign-ins, images and unfinished work. Do not run two different versions at the same time: each one rebuilds the agent images for itself.

## Give unfinished work to the other agent

Each agent keeps its work in a volume of its own, so changing the label of an issue makes the other agent start from zero. In a checkout of BranchValet, with both agent containers running and the work stopped, run:

```sh
node tools/hand-over.mjs owner/name 6 codex claude
```

It copies the commits of `agent/issue-6` and puts unsaved work in one more commit, then changes the label. The work of the first agent stays as it is. It stops without changes when a decision waits for you or the other agent already has work of its own on the issue.
