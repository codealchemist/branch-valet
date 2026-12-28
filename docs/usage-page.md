# Usage page

Press **u** in the Issues console to open a live page in the browser. It needs no other terminal and is live while that console is open. After that, the page keeps what it shows and says that it is no longer live.

Without the console, `npm run usage` prints the last runs and opens the same page until you press **q**.

What is left of each account and the running work stay at the top. The tabs below fill the rest of the window, and long lists scroll inside their panel.

| Tab | What it shows |
|---|---|
| Day | How a window filled during a day, and which tasks filled it in each hour. Pick an hour to open its runs |
| Runs of the day | Each run with its time, tokens and estimated use |
| Last 30 days | The use of every hour. Pick a day or an hour to open it |
| By task | One row per issue or PR for up to 90 days, with filters. Open a row to see each run |

Claude, Codex and Copilot are always apart, because their windows cannot be compared.

## How fresh it is

The page looks at the files in `~/.branch-valet` every two seconds. It never asks GitHub, Docker or the accounts, so it is as fresh as those files:

| Data | When it changes |
|---|---|
| Running work and its step | As it happens |
| Tokens of a run | When the run ends |
| Percentages of Claude and Codex | Around each run, and every 15 minutes while an Issues console is open |
| Credits of Copilot | Every hour and around its reviews, while an Issues console is open |
| Titles and states | While an Issues console is open |

## How it is built

A small server in `src/usage-server.mjs` gives the page and sends each change with Server-Sent Events. The browser connects again by itself. The page uses [Preact](https://preactjs.com) and [htm](https://github.com/developit/htm), and there is nothing to compile: what is in `web/` is what the browser loads.

| To change | Edit |
|---|---|
| One tab | Its file in `web/tabs/` |
| The list of tabs and the controls beside them | `web/app.js` |
| The accounts and the running work | `web/parts/strip.js` and `web/parts/running.js` |
| Tables, charts and tooltips | The other files of `web/parts/` |
| How numbers and dates are written | `web/format.js` |
| Colors and sizes | `web/style.css` |
| The data | `src/usage-page.mjs`. The use of each run is worked out in `src/usage.mjs` |

After a change in `web/`, reload the page. After a change in `src/`, open the console again.

Keep one part per file and one element per line, so that two changes rarely touch the same lines. `tests/usage-page.test.mjs` draws every tab without a browser and fails when a file does not load.

## Who can open it

The server listens only on `127.0.0.1`, on a free port, and its address has a key that changes each time. It only reads, and gives nothing but the files of `web/` and the two packages. Requests that use another host name are refused, so a web page cannot reach it through a name of its own. The content policy of the page blocks every other address. Links to GitHub do not reveal the key.
