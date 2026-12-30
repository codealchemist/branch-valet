# Terminal dashboard

One read-only screen with what matters now, in every project that BranchValet works on. It keeps itself up to date, so leave it open in a second terminal beside the Issues console.

```sh
branch-valet dashboard
```

It is also in the menu of `branch-valet`. Press **q** to close it. Only one can be open at a time. There are no other keys: the dashboard never starts, stops or changes work, and it does not count as an open console.

```text
BranchValet · horizon-shelter   ● Issues console open   ● Auto Send on   GitHub read 18:50              q quit  18:50:53
╭─ WAITING ON YOU ─────────────────────────────────────────────────── 3 ─╮ ╭─ SYSTEM ──────────────────────────────────╮
│ ▸ Decide on 2 privacy findings in issue 40 · Save the game on exit     │ │ ● no problem found                        │
│ ▸ Fix the conflicts of PR 62 · Show the weather on the map             │ │   Disk           64.1 GB free             │
│ ▸ Approve and merge PR 61 on GitHub · Add a lamp to the entrance       │ │   Docker memory  41% used (18:41)         │
│                                                                        │ │   Load           3.2 for 8 cores          │
│                                                                        │ │   Last failure   15:50 · issue 37         │
│                                                                        │ │   Docker did not answer in time           │
╰────────────────────────────────────────────────────────────────────────╯ ╰───────────────────────────────────────────╯
╭─ RUNNING ────────────────────────────────────────────────────────── 3 ─╮ ╭─ AGENTS ──────────────────────────────────╮
│ ▲ Claude  PR 64     Review · no progress for 11 min                    │ │ ⠋ Claude  working · read 18:43            │
│   ████████████████████ 30 min, normal 20                               │ │   5 h   █████░░░ 62% left until 20:10     │
│ ● Codex   issue 43  Implementation                                     │ │   week  ██████░░ 71% left until Tue 18:50 │
│   ██████████░░░░░░░░░░ 23 min, normal 45                               │ │ ⠋ Codex   working · read 18:43            │
│ ○ Codex   issue 44  Waits: its agent has all turns of this kind taken  │ │   5 h   ███████░ 88% left until 20:10     │
│                                                                        │ │   week  █░░░░░░░ 14% left until Tue 18:50 │
╰────────────────────────────────────────────────────────────────────────╯ ╰───────────────────────────────────────────╯
╭─ PRs ──────────────────────────────────────────────────────────────────╮ ╭─ TODAY ───────────────────────────────────╮
│ 4 open · ready 61 · conflicts 62 · working 64 · 1 other                │ │ 1 PR merged · 1 run finished              │
╰────────────────────────────────────────────────────────────────────────╯ ╰───────────────────────────────────────────╯
```

This is how it looks in a terminal of at least 120 columns. In a narrower one, what waits for you, RUNNING and PRs use the whole width, and SYSTEM and AGENTS stay side by side. With less than 74 columns, or few rows, there are no boxes: every part is in one column, with a line over it.

An empty row separates the parts while there is room. In a short terminal, the lists get shorter, and the number on the right says how many more there are. TODAY and PRs go before what waits for you, the system and the running jobs. With more than one project, each line names its own.

**What you need to act on is never what gets cut.** The end of a title is, with `…`. A long action goes on in the next row, and a line with several details drops whole ones. Work that is stuck or late has `▲` and is first. `○` is waiting or off.

## How fresh each part is

The dashboard reads the files in `~/.branch-valet` every second. It never asks GitHub or Docker, and it writes nothing but `open/dashboard.pid`, which says that it is open.

| Part | While the Issues console is open | While it is closed |
| --- | --- | --- |
| Waiting on you, PRs | Up to date. The console reads GitHub every minute | Dimmed, with the time of the last data. A merge on GitHub shows once the console opens again |
| Running | Up to date | Up to date, because [jobs go on](../README.md#close-the-console-while-agents-work) without the console |
| Agents, their state | Up to date, with the [symbols of the console](../README.md#agents). What they work on never depends on the console | Dimmed, with the time it was last seen |
| Agents, usage | Every 15 minutes, and around each run. Copilot every hour, and around its reviews | Only around runs, and not for Copilot |
| System, disk, load and memory pressure | Every minute, by the dashboard itself | The same |
| System, Docker memory | When a job starts, with its time | The same |
| Last failure, for a day | When one happens | The same |
| Today, titles | [The export](dashboard-export.md), every 5 minutes or after a job ends | Stops, with the time of the last update |

- **`GitHub not read since`** means that the console is open but cannot reach GitHub.
- **Usage says what is left**, and other places can say what is used: `81% left` is the same as `19% used` in the Claude app. The time after `read` is when that figure was read, so it can be a few points behind while an agent, or you, use that account.
- **`reset at 20:00, not read yet`** means that the window has started again and nothing has read the new figure.
- Only [failures of the system](system-failures.md) show here. `branch-valet system` has the details. Nothing pauses the work after one.
- PRs that no agent worked on are not counted.
- A title that looks like private data is [left out](dashboard-export.md#read-it).
