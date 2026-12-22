# New issues

Turn a rough idea, a todo list or meeting notes into GitHub issues, one reviewed draft at a time. In Issue Dispatcher, press **n**. **Esc** returns to the issue list. Agents keep drafting while you are there, and the **New issues** button shows what is going on: drafting, failed, to decide, to create and to draft. It also counts what you saved before a restart. A message in the issue list tells you when an agent finishes or fails, and the result is still there when you press **n** again.

## Add ideas

- **n Write one.** Type or paste the idea. **Enter** lets the agent draft it, **Tab** only adds it to the list.
- **i Import from a file.** Type part of a file name, or type or drop a path that starts with `/`, `~` or `.`. Any text file up to 200 KB works.

A file with bullets can be read in two ways. The better one for that file is preselected:

| | One issue per bullet | Let the agent find the issues |
| --- | --- | --- |
| Best for | Todo lists such as `todo.md` | Notes, specs and other prose |
| Items | Every top-level bullet with its nested bullets and wrapped lines. Headings give context. Checked bullets and bullets that end with an issue number are left out. | What the agent considers separate work. It merges related notes and leaves out finished work and chatter. Skip what you do not want before drafting. |
| The file | Stays linked: new bullets show up when you open New issues. Each bullet gets its number once the issue exists, such as `- Add sound (#12)`. Nothing else changes. | Never changed. |

A file without bullets goes straight to the agent. **X** takes an idea or a file and its drafts off the list. The file itself stays.

## Review and create

1. **Analyze.** **A** analyzes every new item, **r** only the selected one. The agent reads the code and drafts a title, description and acceptance criteria. It also says when an item has open questions, looks finished, duplicates an issue or should be split. **p** switches between Claude and Codex. You can review drafts as they arrive.
2. **Refine.** **D** opens a discussion with the agent about the draft. It updates the draft, which you see when you exit. The first discussion per repository asks whether to trust the folder: it is the disposable copy inside the container. **e** opens the draft in `$VISUAL`, `$EDITOR` or `vi`. **S** splits an item into the suggested parts and **J** undoes that. Changing a draft clears its acceptance.
3. **Decide.** **a** accepts and **x** skips. **l** adds labels: an agent and `status:ready`. Without it the issue gets no labels. With Auto Send on, a ready issue starts on the next poll.
4. **Create.** **s** lists the accepted issues and **y** creates them. Nothing is created before that. Open questions are not copied into the issue. The issue list refreshes right away.

## Good to know

- Agents read the default branch **on GitHub**. Local or unpushed changes are not visible to them.
- Drafting has its own limit of **two agents at once**, across both providers. It never waits for issue or PR work, and issue and PR work never waits for it. Reading an imported file and discussing a draft count towards the two.
- One agent handles a whole file, item by item and in the same session, so it remembers the code it read and its earlier drafts. Two files or ideas can be drafted side by side. Items you add to a file that is being drafted join the same agent. The session is deleted when the file is done.
- Docker memory is the one thing all agents share. If it runs short, a draft waits and says so.
- Drafts and decisions are saved in `~/.issue-dispatcher/drafts`, so you can quit and continue later. Changing a bullet's text makes it a new item without a draft.
- An open issue with exactly the same title is never created twice. The item is held back so you can rename or skip it. The check covers the latest 200 issues.
- If GitHub fails halfway, created issues are kept and the remaining ones stay accepted. Press **s** to continue.
- A stopped provider is started when needed. Sign in from the issue list: **c** for Claude or **C** for Codex, then **6**.
