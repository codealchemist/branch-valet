# Working on BranchValet

You need this page only to change BranchValet itself. To use it, [install it](../README.md#install).

```sh
git clone https://github.com/codealchemist/branch-valet.git
cd branch-valet
npm ci
npm start -- ../my-project
```

In a checkout, the current folder is BranchValet, so `npm start` and the scripts below take the folder of the project after `--`.

| Installed | In a checkout |
| --- | --- |
| `branch-valet` | `npm start -- <folder>` |
| `branch-valet issues` | `npm run issues -- <folder>` |
| `branch-valet logs 30` | `npm run logs -- <folder> 30` |
| `branch-valet dashboard`, `duet`, `usage`, `system`, `export`, `cleanup`, `migrate` | `npm run` with the same name |
| `branch-valet security-setup`, `duet alerts`, `duet-labels` | `npm run security:setup`, `duet:alerts`, `duet:labels` |
| Any command | `node src/cli.mjs -C <folder> <command>` |

`npm run prs -- <folder>` opens the old [PR Dispatcher](pr-dispatcher.md), which only exists in a checkout and is going away.

**A checkout shares `~/.branch-valet` and the Docker containers with an installed copy.** To keep them apart, set `DISPATCH_STATE_DIR` to another folder. The containers and images are still the same ones.

A checkout does not look for new versions. Update it with Git.

## Tests

```sh
node --test tests/*.test.mjs
```

The tests read your personal settings unless `DISPATCH_STATE_DIR` is set. Unset `GIT_AUTHOR_NAME` and `GIT_AUTHOR_EMAIL` first if your shell exports them.

## The package

`npm pack --dry-run` lists what the npm package contains. The list is `files` in [`package.json`](../package.json), and a test installs the real package and runs it from another repository. The documentation is not in the package: messages link to it on GitHub.
