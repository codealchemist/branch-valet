# Todo to issues

Turn a local `todo.md` into GitHub issues, one reviewed draft at a time. Choose **Todo to issues** in `npm start`, or run it directly:

```sh
npm run todos -- ../horizon-shelter
```

The project needs a GitHub repository and a `todo.md` in its root folder. Every top-level bullet is one item, including its nested bullets and wrapped lines. Headings give context. Checked items (`- [x]`) and items that already end with an issue number are left out.

## Steps

1. **Analyze.** **A** analyzes every new item, **r** only the selected one. The agent reads the code and drafts a title, description and acceptance criteria. It also says when an item has open questions, looks finished, duplicates an issue or should be split. **p** switches between Claude and Codex. Items run one at a time, and you can review drafts as they arrive.
2. **Refine.** **D** opens a discussion with the agent about the draft. It updates the draft, which you see when you exit. The first discussion per repository asks whether to trust the folder: it is the disposable copy inside the container. **e** opens the draft in `$VISUAL`, `$EDITOR` or `vi`. **S** splits an item into the suggested parts and **J** undoes that. Changing a draft clears its acceptance.
3. **Decide.** **a** accepts and **x** skips. **l** adds labels: an agent and `status:ready`. Without it the issue gets no labels. With Auto Send on, a ready issue starts on the next poll.
4. **Create.** **s** lists the accepted issues and **y** creates them. Nothing is created before that. Open questions are not copied into the issue.

Once an issue exists, its number is added to the item in `todo.md`, such as `- Add sound (#12)`. A split item gets all its numbers when every part is created or skipped. This is the only change the tool makes to the file.

## Good to know

- Agents read the default branch **on GitHub**. Local or unpushed changes are not visible to them.
- Drafts and decisions are saved in `~/.issue-dispatcher/todos`, so you can quit and continue later. Changing an item's text makes it a new item without a draft.
- An open issue with exactly the same title is never created twice. The item is held back so you can rename or skip it. The check covers the latest 200 issues.
- If GitHub fails halfway, created issues are kept and the remaining ones stay accepted. Press **s** to continue.
- Sign in to a provider first from the Issues console. A stopped provider is started when needed.
