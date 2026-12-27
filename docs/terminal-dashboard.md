# Terminal dashboard

One read-only screen with what matters now, in every project that BranchValet works on. It keeps itself up to date, so leave it open in a second terminal beside the Issues console.

```sh
npm run dashboard
```

It is also in the menu of `npm start`. Press **q** to close it. Only one can be open at a time. There are no other keys: the dashboard never starts, stops or changes work, and it does not count as an open console.

```text
BranchValet dashboard · horizon-shelter                         q quit  18:50:53
Issues console open · Auto Send on · GitHub read 18:50

WAITING ON YOU (3)
  Decide on 2 privacy findings in issue 40 · Save the game on exit
  Fix the conflicts of PR 62 · Show the weather on the map
  Approve and merge PR 61 on GitHub · Add a lamp to the entrance

SYSTEM  no problem found · disk 64.1 GB free · Docker memory 41% used (18:41)
  Last failure 15:50 · issue 37 · Docker did not answer in time

RUNNING (3)
  Codex   issue 43  Implementation · 23 min, normal 45
  Claude  PR 64     ! Review · 30 min, normal 20 · no progress for 11 min
  Codex   issue 44  In line: its agent has all turns of this kind taken

USAGE     READ
  Claude  18:43  5 h 62% left, resets 20:10  week 71% left, resets Tue 18:50
  Codex   18:43  5 h 88% left, resets 20:10  week 14% left, resets Tue 18:50

PRs  4 open · ready 61 · conflicts 62 · working 64 · 1 other

TODAY  1 PR merged · 1 run finished
```

A small terminal shows less: TODAY goes first, then the long lists get shorter and say how many more there are. With more than one project, each line names its own.

## How fresh each part is

The dashboard reads the files in `~/.branch-valet` every second. It never asks GitHub or Docker, and it writes nothing but `open/dashboard.pid`, which says that it is open.

| Part | While the Issues console is open | While it is closed |
| --- | --- | --- |
| Waiting on you, PRs | Up to date. The console reads GitHub every minute | Dimmed, with the time of the last data. A merge on GitHub shows once the console opens again |
| Running | Up to date | Up to date, because [jobs go on](../README.md#close-the-console-while-agents-work) without the console |
| Usage | Every 15 minutes, and around each run. Copilot every hour, and around its reviews | Only around runs, and not for Copilot |
| System, disk, load and memory pressure | Every minute, by the dashboard itself | The same |
| System, Docker memory | When a job starts, with its time | The same |
| Last failure, for a day | When one happens | The same |
| Today, titles | [The export](dashboard-export.md), every 5 minutes or after a job ends | Stops, with the time of the last update |

- **`GitHub not read since`** means that the console is open but cannot reach GitHub.
- **Usage says what is left**, and other places can say what is used: `81% left` is the same as `19% used` in the Claude app. READ is the time of the figure, so it can be a few points behind while an agent, or you, use that account.
- **`reset at 20:00, not read yet`** means that the window has started again and nothing has read the new figure.
- Only [failures of the system](system-failures.md) show here. `npm run system` has the details. Nothing pauses the work after one.
- PRs that no agent worked on are not counted.
- A title that looks like private data is [left out](dashboard-export.md#read-it).
