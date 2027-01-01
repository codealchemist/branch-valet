# Creating issues

BranchValet works from GitHub issues. There are three ways to create them:

| Where | Use it for |
| --- | --- |
| [Claude Duet](#start-in-claude-duet) | The first place to go. Chat with Claude about the work, and Claude creates the issues. |
| [GitHub](#create-one-on-github) | Creating an issue manually when needed. |
| [Issues console](#draft-in-the-issues-console) | Drafting from an idea, a todo list or notes with a local agent that reads the code. |

**Check for private data before you create an issue.** Only the Issues console does this for you, for the issues it creates. Issues from Duet or GitHub are published right away, and BranchValet first sees them afterwards. Whoever creates one, a person or an agent such as Duet, is responsible for that check. Look for keys, passwords, tokens and personal data, also in pasted logs and screenshots.

In a project that plans with BMAD, you can also [create the issues from its stories](bmad.md).

## Start in Claude Duet

### Connect Duet to GitHub

Duet reaches GitHub through the [Claude GitHub App](https://github.com/apps/claude). Install it once:

1. Open the [app's installation page](https://github.com/apps/claude/installations/select_target) and sign in to GitHub.
2. Choose the account that owns the repository.
3. Under repository access, choose **Only select repositories** and pick the ones you use with BranchValet.
4. Review the permissions and select **Install**. Creating issues needs **Issues: Read and write**, which the app requests.

GitHub grants the app's [whole permission set](https://code.claude.com/docs/en/github-actions#github-app-permissions), which goes beyond issues, so keep the list of repositories short. To change the list later, open **Settings → Applications → Installed GitHub Apps** on GitHub and select **Configure** next to Claude.

### Create the issues

Asking Claude for a privacy check helps, but it is not a guarantee: BranchValet cannot enforce it or see whether it happened. Read the text yourself too.

1. Open the Claude Duet app and tell Claude which repository the work is for and what you want.
2. Discuss the goal, scope and acceptance criteria until they are clear. Ask Claude to split independent work into separate issues.
3. Ask Claude to check the text for private data and show it to you before anything is created. For example: "Before you create these issues, check the titles and descriptions for keys, passwords, tokens and personal data. List what you find without repeating the values, and wait for my OK."
4. Read the text, then ask Claude to create the issues on GitHub. For example: "Create these as two issues in OWNER/REPO, each with acceptance criteria. Add the type of change as a label, type:feature, type:fix, type:refactor, type:docs or type:chore, and no other label yet."
5. Check them on GitHub or in the Issues console, then [hand them to an agent](#hand-an-issue-to-an-agent).

## Create one on GitHub

Open the repository's **Issues** tab, choose **New issue** and describe the goal and acceptance criteria. This suits a quick fix, or a time when Duet is not available. Read the text for private data before you submit it.

## If private data was published

Revoke or replace any key, password or token first. Editing an issue is not enough, because GitHub keeps its [edit history](https://docs.github.com/en/communities/moderating-comments-and-conversations/tracking-changes-in-a-comment). Delete the revision from that history, or delete the issue.

## Hand an issue to an agent

The Issues console lists up to 100 open issues and polls every minute by default. Press **r** to see a new one right away.

- **The author must be a collaborator.** Agents do not work on an issue that [someone else](security-architecture.md#who-can-take-part) opened, whatever its labels say.
- **Labels start the work.** An issue needs `status:ready` and one agent label, `agent:claude` or `agent:codex`. Press **l** in the Issues console, or add them in Duet or on GitHub. The [standard labels](labels.md) exist once the Issues console has started on that repository.
- **Give it a type.** One of the [`type:` labels](labels.md#types-of-change) says where the change goes in the changelog. The console marks the issues that lack it, and **T** sets it or asks an agent.
- **Auto Send acts on them.** With Auto Send on, an issue with both labels starts on the next poll. Leave out `status:ready` until you have checked the issue. With Auto Send off, press **w** to start it.
- **Put the requirements in the description.** The implementing agent receives the title and description, not the issue comments. Discussions and reviews receive the comments too.

## Draft in the Issues console

Turn a rough idea, a todo list or meeting notes into GitHub issues, one reviewed draft at a time. In the Issues console, press **n**. **Esc** returns to the issue list. Agents keep drafting while you are there, and the **New issues** button shows what is going on: drafting, failed, to decide, to create and to draft. It also counts what you saved before a restart. A message in the issue list tells you when an agent finishes or fails, and the result is still there when you press **n** again.

With Ollama selected, press **m** in the New issues list to choose an installed local model. Use **←/→** and **Enter**, or press the number beside a model. BranchValet remembers your choice for this repository and uses it for new drafting sessions, note imports and Ollama discussions. Choose **0** to follow the configured standard model again.

If drafting fails, select the **! problem** row. Its preview shows the error and the last 12,000 characters of each available output stream, including a model response that could not be parsed. Use **PgDn/PgUp** to scroll. The diagnostic is saved with the draft until a retry replaces it.

### Add ideas

- **n Write one.** Type or paste the idea. **Enter** lets the agent draft it, **Tab** only adds it to the list.
- **i Import from a file.** Type part of a file name, or type or drop a path that starts with `/`, `~` or `.`. Any text file up to 200 KB works.

A file with bullets can be read in two ways. The better one for that file is preselected:

| | One issue per bullet | Let the agent find the issues |
| --- | --- | --- |
| Best for | Todo lists such as `todo.md` | Notes, specs and other prose |
| Items | Every top-level bullet with its nested bullets and wrapped lines. Headings give context. Checked bullets and bullets that end with an issue number are left out. | What the agent considers separate work. It merges related notes and leaves out finished work and chatter. Skip what you do not want before drafting. |
| The file | Stays linked: new bullets show up when you open New issues. Each bullet gets its number once the issue exists, such as `- Add sound (#12)`. Nothing else changes. | Never changed. |

A file without bullets goes straight to the agent. **X** takes an idea or a file and its drafts off the list. The file itself stays.

### Review and create

1. **Analyze.** **A** analyzes every new item, **r** only the selected one. The agent reads the code and drafts a title, description and acceptance criteria. It also says when an item has open questions, looks finished, duplicates an issue or should be split. **p** switches between Claude and Codex. You can review drafts as they arrive.
2. **Refine.** **D** opens a discussion with the agent about the draft. It updates the draft, which you see when you exit. The first discussion per repository asks whether to trust the folder: it is the disposable copy inside the container. **e** opens the draft in `$VISUAL`, `$EDITOR` or `vi`. **S** splits an item into the suggested parts and **J** undoes that. Changing a draft clears its acceptance.
3. **Decide.** **a** accepts and **x** skips. The agent also proposes the [type of change](labels.md#types-of-change), which becomes a label of the issue. **T** changes it, also after you accept. **l** adds an agent and `status:ready`. Without it the issue only gets its type. With Auto Send on, a ready issue starts on the next poll.
4. **Create.** **s** lists the accepted issues and **y** creates them. Nothing is created before that. Each text is then checked for [private data](../README.md#privacy-check). An issue with a finding is not created: it shows **privacy [U]**, and **U** opens the decision. Accepting every value creates it. Rejecting one replaces it with `[removed]` in the draft, which you read and accept again. The other issues are created as usual. Open questions are not copied into the issue. The issue list refreshes right away.

### Good to know

- Agents read the default branch **on GitHub**. Local or unpushed changes are not visible to them.
- Drafting has its own limit of **two agents at once**, across both providers. It never waits for issue or PR work, and issue and PR work never waits for it. Reading an imported file and discussing a draft count towards the two.
- One agent handles a whole file, item by item and in the same session, so it remembers the code it read and its earlier drafts. Two files or ideas can be drafted side by side. Items you add to a file that is being drafted join the same agent. The session is deleted when the file is done.
- Docker memory is the one thing all agents share. If it runs short, a draft waits and says so.
- Creating an issue needs Docker and the images from `branch-valet security-setup`, also when you wrote it yourself, because of the privacy check.
- Drafts and decisions are saved in `~/.branch-valet/drafts`, so you can quit and continue later. Changing a bullet's text makes it a new item without a draft.
- An open issue with exactly the same title is never created twice. The item is held back so you can rename or skip it. The check covers the latest 200 issues.
- If GitHub fails halfway, created issues are kept and the remaining ones stay accepted. Press **s** to continue.
- A stopped provider is started when needed. Sign in from the issue list: **a**, the number of the agent, then **6**.
