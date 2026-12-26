# BranchValet headless Blender jobs

The [Issues console](../README.md) hosts the FIFO queue shared by Claude and Codex. The PR console can show worker stats but cannot run the relay on its own. Each job starts a fresh Blender 5.3.1 process in an ephemeral container. No Blender process stays resident between jobs. Existing interactive Blender MCP and viewer containers are independent and may be stopped when nobody needs them. The dispatcher never starts or stops them.

## Install and activate

1. Verify the local image with `docker image inspect blender-mcp-sandbox:5.3.1-lab1.0.3`. If missing, build it in the trusted blender-mcp-sandbox checkout using `docker build -t blender-mcp-sandbox:5.3.1-lab1.0.3 .`. The dispatcher never pulls an image from a registry.
2. When active sessions have finished, restart the Issues console with `npm run issues -- <project-folder>`. Use **Restart containers** (**r**) for each provider in the dispatcher to rebuild the sandbox image and refresh the containers. Workspace and home volumes persist. Allow up to ten seconds for the status poll to attach the relay. Run one Issues console per Docker daemon. The PR console can run alongside it.
3. From the project root inside either agent container, run a smoke check.

```sh
blender-job --check art/robot.py
blender-job -v art/buildings.py repair_shop --pull art/out
blender-job art/robot.py --pull public/models
```

The first command should report closed meshes. The second exports one building. The third exports to a custom destination and refuses to overwrite an existing model. Use this command in place of the interactive art/run_in_blender.py inside agent containers. The latter still uses MCP for interactive work.

## Script contract

The client sends the script, optional sibling lib_blender.py, and ARG, CHECK and VERBOSE values. The library runs first in the same Python namespace. Other workspace files are unavailable. Print diagnostics to stdout. Write self-contained GLBs or PNG previews directly under `/home/blender/work/export`. Scripts must explicitly render previews. Use simple alphanumeric names with underscores or hyphens, starting with a letter or digit, up to 64 characters before the extension.

Check mode returns only the report. Export mode defaults to art/out and replaces files only under that directory. Other destinations require new names. The client checks all names, GLB structure and embedded resources using the validator adapted from blender-mcp-sandbox/pull_glb.py. PNG checks cover the signature only. Treat generated content as untrusted. Simultaneous jobs in one provider wait on its local socket. The dispatcher serializes requests from the two providers in arrival order.

## Isolation and troubleshooting

The dispatcher connects to each running agent via docker exec and a Linux abstract Unix socket inside its network namespace. Only request and response data cross the pipes. Agents never receive Docker access. The worker has no network, host mounts, credentials or persistent storage. It runs as the image's unprivileged user with a read-only root, bounded tmpfs, dropped capabilities, 3 CPUs, 3 GiB memory and a 240 second timeout. Jobs are limited to 1 MiB of JSON input, the last 64 KiB of logs and 200 artifacts totaling 32 MiB. A nonzero script exit returns diagnostics and no artifacts.

If the queue is unavailable, check that the dispatcher is running and the agent image has been refreshed. For worker launch errors check the image tag and `docker ps --filter name=branch-valet-blender`. The fixed name prevents overlapping workers across restarts. Pending jobs are in memory. After a restart allow an interrupted worker to exit before retrying. A disconnected client may leave a job running until timeout. No automatic retries occur.
