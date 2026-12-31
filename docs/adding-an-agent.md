# Add an agent

Each agent is one folder in [`tools/agent-sandbox/agents/adapters`](../tools/agent-sandbox/agents/adapters). The rest of BranchValet asks that folder what the agent can do, and never checks which agent it is. So a new agent is a new folder, without changes elsewhere. A test fails when the core names an agent.

Adapters come only with BranchValet. A repository or a personal folder cannot add one, because its code runs on your computer. To add an agent, use a [checkout](development.md).

## Before you start

Check these with the real tool. Without them, the agent does not fit:

- It is a npm package that runs in Linux, without asking anything, from one command with the prompt.
- It can continue a session by an id.
- It has a mode that cannot change files, for reviews and discussions.
- It can use an MCP server, for the browser of the live tests.
- You know the exact hosts that it needs. GitHub is not possible. A model that runs on this computer is `host.docker.internal`. The proxy then allows that host on port 11434, and only `/api/tags` and `/v1/`.
- Its sign-in works in a container, for example with a code, and a command tells whether you are signed in. A local model has no account: the check then tells whether that model server is ready.

Also read what the tool sends to its provider. The proxy allows hosts, and does not see what goes to them. If the tool can send more than its work needs, turn that off in `etc/`, as [Grok](../tools/agent-sandbox/agents/adapters/grok/etc/requirements.toml) does, and check it against a simulated server.

## The folder

Start from the [smallest complete adapter](../tests/fixtures/test-agent), which the tests use. The name of the folder is the id, in lowercase: it appears in labels (`agent:<id>`), containers, volumes and settings.

| File | What it holds |
| --- | --- |
| `adapter.json` | Facts: names, hosts, sign-in, models |
| `commands.mjs` | The commands of each kind of turn, and how to read their output |
| `turn.sh` | How a turn starts inside the container |
| `forget.sh` | How to delete the session `$session_id` |
| `package.json`, `package-lock.json` | The tool, with its exact version |
| `usage.py` | Optional: reads the tokens of a turn |
| `etc/` | Optional: settings that the agent must not change. The image copies them to `/etc/<id>`, which belongs to root |
| `check-session.sh`, `cleanup-work.sh` | Optional: check that a saved session still exists, and delete more data of an issue |

BranchValet checks every folder when it starts, and says what is wrong.

### adapter.json

| Name | Meaning |
| --- | --- |
| `name` | The id with your capitals, such as `Codex`. Reviews start with it |
| `tool` | Optional: the name of the program, when it is another one, such as `Claude Code` |
| `about`, `guide` | What the first-time screen says, and which work Agent Routing gives it |
| `color` | The color of its label |
| `bin` | The programs to install. One has the name of the folder |
| `network` | Lists of exact hosts: `model`, `auth` and `service`. `host.docker.internal` is a model on this computer |
| `signIn` | `command` signs in and `check` ends with 0 when you are signed in and `signOut` signs out. `volume` keeps the sign-in in its own volume: `path` in `/home/agent` and `env`, a variable that can name another volume |
| `models` | `model` and `effort` for `light`, `standard` and `deep` |
| `skills` | Folders of a repository that the tool reads as instructions. Changes in them are shown before a push |
| `nestedSandbox` | `true` when the tool makes its own sandbox and needs [more system calls](updates.md#pinned-versions) |
| `default` | Only for the agents that everyone has. Leave it out: a new agent stays off until you choose it |

Any other name is refused. An adapter cannot ask for a mount, a port or another option of Docker.

### commands.mjs

| Name | Meaning |
| --- | --- |
| `model({model, effort})` | The arguments that choose the model |
| `edit(message, dir)`, `discussion(prompt)` | An interactive session that can change files, and one that cannot |
| `report(live)` | A turn that only reads. The prompt comes on stdin. With `live`, it can use `/usr/local/bin/browser-mcp` |
| `draft({id, resume, modelFlags, measure})` | A turn that only reads, with a session |
| `finalMessage(output)` | The last answer in the output of a turn |
| `errorMessage(output)` | The error of a turn that failed |
| `limits` | Optional: patterns of the messages about usage limits, and when each limit ends |
| `forget` | The shell command that deletes the session `$1` |
| `cleanAuth`, or `keepAuth` and `restoreAuth` | Which files of the sign-in stay when the container [changes repository](container-reset.md). The first is for an agent with `signIn.volume` |
| `analysis({modelFlags, maxBudgetUsd})`, `readAnalysis(text)` | Optional: read an issue for [Agent Routing](labels.md#who-chooses-the-agent-and-the-level). Then `analyzer.agent` in your [settings](settings.md#personal-settings) can name this agent |
| `listModels` | Optional: lists the [models of the account](labels.md#model-levels) without calling one. `command` runs in the container, `ask` holds the lines to send it, and `read(event)` gets each line of its output, as JSON, and returns a list of `{id, name, efforts, usual}`. `usual` marks the model that takes the place of one that the account does not offer |
| `usage`, `weigh`, `modelName`, `background`, `activity` | Optional: usage limits, cost, a readable model name, processes that are not work, and long commands. Without them the console says "not reported" or shows less |

The folders of [Claude](../tools/agent-sandbox/agents/adapters/claude/commands.mjs) and [Codex](../tools/agent-sandbox/agents/adapters/codex/commands.mjs) show the optional parts.

## Agents that work on GitHub

Copilot has no container here. Its adapter has only `adapter.json`, with `"type": "github"`. What GitHub needs to ask Copilot for a review is part of BranchValet, so another agent of this type needs changes in the core.

## Before you call it done

1. `npm test` passes. It includes the check of the folder.
2. Record the commands with `node tests/record-commands.mjs > tests/fixtures/agent-commands.json`, and read the difference: the other agents must not change.
3. Add the folder to [`dependabot.yml`](../.github/dependabot.yml), so that new versions are proposed.
4. Choose the agent in `branch-valet setup`, which builds its image and opens its sign-in.
5. With the real account, run one issue to its pull request, one review and one read-only discussion.
6. In the review and the discussion, ask it to create a file. It must not be able to.
7. In the container, ask it to open `https://api.github.com`. The proxy must refuse.
8. Restart the container, and continue the same issue. It must remember the session and the sign-in.
