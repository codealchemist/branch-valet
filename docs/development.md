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
npm test
```

`npm test` gives each test file an empty home folder of its own, so your personal settings and data neither change the result nor get touched. For one file, run `node --test --import ./tests/clean-home.mjs tests/NAME.test.mjs`. Without `--import`, a test reads your own settings.

## Try the installed command

```sh
npm run install:local
```

This packs the checkout as npm would publish it, installs that package globally in place of any other copy, and says whether it worked and whether a new terminal finds the command. It opens nothing. Then go into any repository and run `branch-valet`. Run the script again after each change. Nothing is published.

It stops if a console or an agent of the installed copy is running.

To go back to the published version, run `npm install -g branch-valet@latest`.

## The package

`npm pack --dry-run` lists what the npm package contains. The list is `files` in [`package.json`](../package.json), and a test installs the real package and runs it from another repository. The documentation is not in the package: messages link to it on GitHub. An installed copy links to the pages of its own version, at the tag `v<version>`, which the [release](releases.md) creates. A version that is published by hand needs that tag too.
