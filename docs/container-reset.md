# Changing repositories

Claude and Codex each have one agent container, and it works for one repository at a time. When a console of another repository starts that provider, or its queue needs it, BranchValet destroys the container and starts a clean one. This way nothing that an agent of one repository wrote can reach the next one: no checkout, npm cache, conversation or setting.

## What happens

1. **BranchValet checks that the container is free.** While a job of the other repository runs, or its console is open, the change waits. The console says which one, and tries again by itself when work is queued.
2. **It looks for work that is not on this computer**: uncommitted changes, stashes, and commits that the private copy of the repository in `~/.branch-valet/git` does not have. The check runs in a separate container that has no network and can only read the checkouts.
3. **If there is any, it asks.** The console lists the issues and PRs, and nothing is destroyed until you choose **Destroy it and start clean**. The queue leaves that provider alone until you decide. To keep the work, open the console of the other repository and let the agent finish.
4. **If there is none, it goes on** and shows a notice. The automatic queue does not stop.
5. **It destroys the container and its three volumes**, workspace, home and exchange, and creates new ones. The console shows each step with its time. The first build of the images takes several minutes.

## What is kept

| Kept | Where |
| --- | --- |
| Provider sign-in | `branch-valet-claude-auth` and `branch-valet-codex-auth`, shared by every repository. Only the sign-in is copied, not settings, conversations or MCP sign-ins |
| Unpublished commits that already reached this computer | The private copy of their repository in `~/.branch-valet/git`. When that repository gets the container back, their branches are restored. If one cannot be restored, it stays on this computer and the console says so |
| Records of decisions, checks and usage | `~/.branch-valet`, as before |

The conversations of the agents are lost. When work goes on after a change, the agent starts a new session with the issue, its comments and the branch.

The repository of each container is written in `~/.branch-valet/agent-repos`, where agents cannot change it. A container from before that record is recognized by the names of its checkouts.

## Limits

- Issues and PRs of the same repository share the container. They are not isolated from each other.
- Every repository uses the same sign-in, so an agent can read the credentials of its own provider.
- Files ignored by Git, such as a local `.env` that an agent wrote, do not count as unsaved work and are lost.
- Two repositories cannot use the same provider at the same time. One can use Claude while the other uses Codex.
