# Several people in one repository

Each person runs BranchValet on their own computer, with their own GitHub account and their own Claude, Codex and Copilot plans. **The assignee of an issue on GitHub says whose BranchValet works on it.** There is no server and nothing else to configure.

If you are the only person who can push to the repository, nothing is assigned and none of this applies.

## Who takes what

| Issue | What your BranchValet does |
| --- | --- |
| Assigned to you | Works on it |
| Assigned to nobody | Can take it. It assigns the issue to you first |
| Assigned to someone else | Shows it with that name, and starts nothing on it |

- **To hand an issue over**, change its assignee on GitHub.
- **Before handing over, publish what you have.** Unpublished work stays on the computer that made it. The console warns about it when it knows that this computer has some.
- **If two people take the same issue at once**, the first assignment that GitHub recorded counts. The other BranchValet removes its own and leaves the issue.
- With Auto Send on, your BranchValet takes a new issue only when one of your agents is free and no ready issue of yours waits. So nobody collects the whole list.

## Pull requests

A pull request belongs to its assignee. Without one, it belongs to the assignee of its issue, or else to the person who opened it. BranchValet assigns the ones that it opens to you.

Reviews and fixes run on the computer of that person. You can still read the pull request of someone else in the list, with its diff.

## What is shared

| Shared through GitHub | Only on each computer |
| --- | --- |
| Issues, labels, pull requests, reviews and comments | Agents, sign-ins and usage limits |
| [Shared settings](settings.md#shared-settings) of the repository | [Personal settings](settings.md#personal-settings) and Auto Send |
| Allowed personal data, in [`privacy.json`](../README.md#privacy-check) | Unpublished work, drafts and decisions |

BranchValet knows who can push to the repository because it asks GitHub, once an hour. If GitHub has not answered yet, it assigns issues as if there were several people.

## Protect the default branch

With several people, a pull request can need the approval of someone else. In the rules of the default branch, require a pull request, one approval, and review from Code Owners. Then add a `.github/CODEOWNERS` file that names who approves changes to sensitive files:

```text
/.branch-valet/     @owner
/.github/           @owner
```

**This only works from the second person on.** GitHub does not let anyone approve their own pull request, and the ones of your agents are opened with your account. While you are alone, require a pull request without approvals.
