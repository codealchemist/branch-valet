# Settings

There are two files, and you need neither to start. The defaults come with BranchValet, in [`dispatcher.config.json`](../tools/agent-sandbox/dispatcher.config.json). Do not edit that one: an update replaces it.

| File | Who it is for | What it can hold |
| --- | --- | --- |
| `.branch-valet/config.json` in the repository | Everyone who works on the project | Labels, models and limits of the agents, and where the work is planned |
| `~/.branch-valet/config.json` on your computer | You, in all repositories | Your agents, extra network addresses, the update check, and any other default |

When both name the same model, yours counts. For the limits of the agents, the lower number counts. Close and open the console after a change.

## Shared settings

Commit this file as `.branch-valet/config.json`, next to [`release.json`](releases.md) and [`privacy.json`](../README.md#privacy-check). All of it is optional:

```json
{
  "labels": [
    {"name": "area:web", "color": "2DA44E", "description": "The web client"}
  ],
  "models": {
    "standard": {"claude": {"model": "claude-opus-5-6", "effort": "medium"}}
  },
  "agents": {"development": 2, "review": 2}
}
```

| Setting | Meaning |
| --- | --- |
| `labels` | More labels to create, or another color or description for the [usual ones](labels.md). The console creates the missing ones when it opens, in a repository that you accepted, and `branch-valet setup` also corrects them |
| `models` | The model and effort of an agent for the levels `light`, `standard` and `deep` |
| `agents` | How many development and review turns each agent runs at once, from 1 to 10, on each person's computer |
| `planning` | Whether the project [plans with BMAD](bmad.md#say-where-the-plan-is), and where. With `bmad`, the console has a Stories view. With `none`, BranchValet ignores a BMAD that is installed, also its [labels and developer agent](bmad.md#amelia-builds-the-issues) |

**BranchValet reads this file from the default branch on GitHub**, never from your folder or from a pull request. A change counts after its merge. If GitHub does not answer, the last copy is used.

**A repository cannot decide about your computer.** It cannot open the network, turn on Auto Send, choose your agents or change a command. A setting that is not in the table is left out, and the console names it when it opens.

When an agent changes anything in `.branch-valet/`, the work stops in the Security step and asks you, because these files decide how later work is checked.

## Personal settings

```json
{
  "agents": ["claude", "codex"],
  "repositories": {
    "owner/name": {"agents": ["claude", "copilot"]}
  },
  "network": {"allow": ["docs.example.com"]},
  "updates": {"checkHours": 8},
  "keepAwake": true,
  "resources": {"workers": {"agent": {"development": 1}}}
}
```

| Setting | Meaning |
| --- | --- |
| `agents` | The agents that you use. `branch-valet setup` writes it |
| `analyzer.agent` | The agent that reads new issues for [Agent Routing](labels.md#who-chooses-the-agent-and-the-level), `claude` unless you change it. It must be [able to do it](adding-an-agent.md#commandsmjs). Set `analyzer.model` with it |
| `repositories` | Other agents for one repository |
| `network.allow` | More addresses that agents may reach, [see below](#network-of-the-agents) |
| `updates.checkHours` | How often to look for a [new version](updates.md#new-versions-of-branchvalet), from 1 to 720 hours. `0` turns it off |
| Anything in [`dispatcher.config.json`](../tools/agent-sandbox/dispatcher.config.json), except `agentCommands` | Your value instead of the default. Write only what you change, inside the same names |

A mistake in this file stops the start and says what is wrong, because guessing could start an agent that you turned off.

These are the defaults that people change most:

| Setting | Default | Meaning |
| --- | --- | --- |
| `pollIntervalSeconds` | 60 | How often the console reads GitHub |
| `maxIssues` | 100 | How many open issues it lists |
| `reviewRounds` | 2 | How many times a review can send a [pull request](labels.md#reviews-that-ask-for-changes) or the texts of a [release](releases.md#the-review-by-the-other-agent) back to an agent by itself, from 0 to 10. `0` turns it off |
| `keepAwake` | `true` | [Keep the Mac awake](../README.md#keep-the-mac-awake) while agents work |
| `resources` | | [Memory and jobs at the same time](../README.md#shared-resource-scheduler) |
| `buildCache` | 4 GB, 3 days | [Docker cleanup](../README.md#docker-cleanup) |
| `captures` | | [Local captures](local-captures.md) and their screen sizes |
| `analyzer` | On | [Who chooses the agent](labels.md#who-chooses-the-agent-and-the-level) |
| `system`, `turns` | | [System failures](system-failures.md) and [long turns](../README.md#how-long-agents-take) |

### Network of the agents

Agents reach only their own model provider. To let them reach another address, add its exact name to `network.allow`. Subdomains are not included. Then restart the agent containers from the console (**a**, its number, then **r**).

**Each address is a way out for the code that an agent can read**, in every repository on this computer. Add only addresses that you trust. GitHub's addresses are refused: BranchValet checks the work of an agent and pushes it.

## Auto Send

Auto Send is not in these files. You turn it on and off with **A** in the Issues console. Each repository has its own value on your computer, and it is off in a new one.

## Other places

| Variable | Meaning |
| --- | --- |
| `DISPATCH_STATE_DIR` | Another folder instead of `~/.branch-valet`. It also moves the personal settings. Only the security database stays |
| `DISPATCH_OSV_DIR` | Another folder for the security database |
