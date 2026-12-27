# Local captures

Agents leave screenshots of what they changed in a folder on your Mac, so that you can look at them before merging. They are never committed, posted on GitHub or shown in Privacy.

## Look at them

Select an issue or a PR and press **S**. The button only shows when there are captures. Its title says how many there are, when they were taken and whether the work changed after that.

- **o** opens the folder. In Finder, the space bar shows an image and the arrows move through them.
- **d**, then **y**, deletes them.

They are in `~/Pictures/BranchValet/<owner>/<repository>/PR <number>/`, or in `Issue <number>` until the work is published. Each file has the name of the state and the size, such as `door-open phone 844x390.png`.

## Screen sizes

| Name | Size | Touch |
| --- | --- | --- |
| desktop | 1920 × 1080 | No |
| laptop | 1366 × 768 | No |
| tablet | 820 × 1180 | Yes |
| phone | 844 × 390, in landscape | Yes |

Change them in `captures` in the [launcher configuration](../tools/agent-sandbox/dispatcher.config.json), with names in lowercase letters. The sizes are of the whole screen. In a browser tab, the address bar takes part of the height.

## When they are deleted

- The first capture of a new update replaces those of the update before.
- When the PR is merged or closed.
- After 7 days.

The last two happen while a console is open, when it starts and every hour. Files of your own in the folder are never deleted.

## How they are made

1. After its last change, the agent brings the app to each state worth seeing, at most six, and runs `browser-tool capture NAME`. The rest uses no agent and no tokens.
2. The [test browser](../tools/agent-sandbox/README.md#live-browser-during-agent-work), a disposable container without credentials or internet access, takes the screenshot in each size and sends raw pixels.
3. BranchValet checks on the Mac that the number of bytes is exactly what the size needs, and writes a new PNG.

A malformed image file can attack the program that opens it. Raw pixels have no structure to attack: any bytes of the right length are just colors. So these files are safe to open, even if a container was compromised. The picture itself can still show something false or private.

## Limits

- The agent chooses the states, so it can forget one. The captures help your check before the merge but do not replace it.
- Without a GPU, a 3D app draws one or two frames per second, so four sizes can take minutes.
- An app that only looks for touch when it loads does not notice the change to tablet or phone.
- They are taken in Chromium. Safari can look different.
- GitHub Copilot does not use this browser, so its PRs have no captures.
- After updating BranchValet, reopen the console and use **Restart containers** (**r**), so that the agents get the new guide.
