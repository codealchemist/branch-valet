# The first time

The first time that you run `branch-valet` in a repository, a screen shows what BranchValet needs, what is already there and what it would change. **Nothing changes until you continue, and it asks again before each installation.** To open the same screen at any time, press **s** in the start menu or run `branch-valet setup`.

BranchValet supports macOS for now. On another system it says so and goes on, but some parts can fail.

## Choose your agents

| Agent | What it does |
| --- | --- |
| Claude | Works on issues and reviews, in Docker |
| Codex | Works on issues and reviews, in Docker |
| Copilot | Reviews pull requests on GitHub, with your Copilot plan |
| Ollama | Works on issues and reviews, in Docker, with a model on this computer |

- **With Claude and Codex**, each one reviews the work of the other.
- **With one of them**, Copilot or you review its work, because an agent does not review its own.
- **With Codex and without Claude**, you choose the level of each issue. Claude does that otherwise.
- **With Copilot alone**, nobody works on issues from BranchValet.

The choice counts for all your repositories. Press **r** on that screen to make it for the current one only. Only the agents that you chose are offered later. To change them, press **a** on the screen, which you open with **s** in the start menu or with `branch-valet setup`. An Issues console that is already open keeps the earlier agents until you open it again.

You do not need Claude Code or Codex on your computer: both come inside the Docker image. Only the optional [Duet connector](duet-connection.md) uses the Claude Code of your computer.

## What each step does

| Step | What is checked | What it can do for you |
| --- | --- | --- |
| Node.js | Version 26 or later, and whether a new terminal finds `branch-valet` | Nothing. Install it from [nodejs.org](https://nodejs.org) before BranchValet |
| Git | Installed, and new enough for [large pushes](../README.md#push-size) | Install it |
| GitHub CLI | Installed, recent and signed in | Install or update it, and open `gh auth login` |
| Docker Desktop | Installed, running, version 4.86.0 or later | Install or update it, and open the app |
| Python 3 | Installed | Install it. Only discussions with agents need it |
| Docker images | The agent image and the proxy of each agent | Build them. The first time takes several minutes |
| Security tools | The scanners and the npm database | Download them. Without them nothing is pushed |
| Claude and Codex sign-in | Signed in inside their container | Start the container and open the sign-in |
| Models of each agent | Which [models and efforts](labels.md#model-levels) your account offers | Nothing. If they cannot be read, the last list or the usual models count |
| Labels on GitHub | The [labels](labels.md) that drive the work | Create or correct them in the repository. Needs write access |

A step that waits for another one says so. Steps that are already done are not repeated, so the second repository usually only asks about its labels.

## Installing a program

For each missing program, BranchValet shows the exact command and lets you choose:

- **Install with Homebrew.** Offered only if you have Homebrew. BranchValet does not install Homebrew.
- **Close and install it by hand.** Opens the official page. Run `branch-valet` again when you are done.
- **Continue without it**, for Docker and Python. The screen says what will not work.
- **Cancel.**

While something runs, you see its last line and how long it has taken. **l** opens the whole output and **x** cancels it. The output is also saved in `~/.branch-valet/setup`, with one file for each step.

If an installer needs the password of your Mac, BranchValet asks before it continues in the plain terminal. You type the password there, to `sudo` itself. BranchValet does not see it.

**You accept Docker's terms yourself, in its app.** Docker Desktop is free for personal use and small companies, and paid for larger ones. An installed program is never updated without asking.

## After the setup

The start menu opens. In a project that has no code or plan yet, its first option is [a guide to plan it with BMAD](plan-guide.md), which is optional. **No agent starts by itself: [Auto Send](../README.md#start-the-issue-queue) is off in each new repository.** BranchValet remembers that you accepted a repository in `~/.branch-valet/repositories` and does not ask again for it.

## If something fails

- **A new terminal answers `command not found: branch-valet`.** With a version manager such as nvm, a global package belongs to the Node.js version that installed it, and the new terminal opened another one. Run `nvm alias default 26` once and open a new terminal, or `nvm use 26` in each terminal. If a project has an `.nvmrc` with another version and your shell follows it, run `nvm use 26` there before `branch-valet`. Without nvm, add the `bin` folder inside the answer of `npm prefix -g` to your `PATH`.
- **The screen says that a program is missing, but you just installed it.** Open a new terminal, so that it reads the new `PATH`, and run `branch-valet` again.
- **Docker Desktop does not answer.** Open it and check whether it waits for you to accept its terms or to finish an update.
- **The labels cannot be created.** Your GitHub account needs write access to the repository, and a fine-grained token needs **Issues → Read and write**.
- **A sign-in ended with an error.** Choose it again. The messages of the agent's own tool stay above in the terminal.
