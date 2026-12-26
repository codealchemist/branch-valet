# Migrating from Issue Dispatcher

BranchValet was called Issue Dispatcher. The rename also changed the names of its Docker containers, networks, images and volumes, and its folder in your home directory. The migration copies your saved data to the new names, so you keep your sign-ins and unfinished work.

You need this once per computer, and only if you used the project under the old name.

## Run it

1. Finish or stop all agent work and quit both consoles.
2. Check that Docker is running and has free disk space for a second copy of the volumes.
3. From the BranchValet checkout, run:

   ```sh
   npm run migrate
   ```

4. Read the list of what will be copied and confirm with **y**.
5. Start a console. Press **c** for Claude or **C** for Codex, then **1**. The first start builds the renamed images, which needs internet access.
6. Check that both providers show as signed in.

Until you migrate, the consoles stop at startup and ask for it, so they never start with empty data by accident.

## What it copies

| Old | New | Holds |
| --- | --- | --- |
| Volumes `issue-dispatcher-agent-<provider>-home` | `branch-valet-agent-<provider>-home` | Claude sign-in, CLI conversations and issue sessions |
| Volumes `issue-dispatcher-agent-<provider>-workspace` | `branch-valet-agent-<provider>-workspace` | Checkouts, including commits that were never pushed |
| Volumes `issue-dispatcher-agent-<provider>-exchange` | `branch-valet-agent-<provider>-exchange` | Files exchanged with the host |
| Volume `issue-dispatcher-codex-auth` | `branch-valet-codex-auth` | Codex sign-in |
| `~/.issue-dispatcher` | `~/.branch-valet` | Drafts, verification records, PR logs and the OSV database |
| Task logs in the temporary folder | The same logs under the new name | Output shown with **e** |

- Containers, networks and images are created again under the new names.
- `resources` and `git` inside the old folder are not copied. They hold the list of running jobs and a cache of GitHub, and are rebuilt when needed.
- Volumes and folders you chose with `CODEX_AUTH_VOLUME`, `DISPATCH_STATE_DIR` or `DISPATCH_OSV_DIR` keep their names and need no copy.

## How it protects your data

- It refuses to start while a console or an agent job is running. It then stops the old containers, so nothing writes during the copy.
- Old volumes are mounted read-only. **Nothing old is deleted.**
- Each volume copy is checked for completeness. A failed copy is removed and the migration stops. Run it again to continue with what is missing.
- Data that already exists under a new name is kept, never overwritten. Only an empty volume or an interrupted copy is filled again.

## Go back or clean up

To go back, stop the new containers, check out the version from before the rename and start its console. It uses the old volumes and folder, which still have the state from the moment of the migration.

The old data takes up disk space. Once you have worked with BranchValet for a while and are sure nothing is missing, you can delete the old containers, volumes, networks and images, and `~/.issue-dispatcher`. **This cannot be undone.** The migration never does it for you. The [Docker cleanup](../README.md#docker-cleanup) only removes old images that have no name.
