#!/bin/sh
set -eu

tool_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
runtime="$tool_dir/bin/agent-runtime.sh"
container=issue-dispatcher-agent-claude

if [ ! -t 0 ] || [ ! -t 1 ]; then
  echo "Run this setup from an interactive terminal so you can complete browser sign-in." >&2
  exit 2
fi

"$runtime" start claude

echo "Sign in with your Claude account. If the browser does not return automatically, follow Claude Code's instructions to paste the login code here." >&2
docker exec --interactive --tty "$container" claude auth login
docker exec "$container" claude auth status >/dev/null
echo "Claude sign-in is stored in the persistent Docker home volume for the Claude agent." >&2
