#!/bin/sh
set -eu

action=${1:?Usage: agent-entrypoint work|pr-work|discuss|discuss-read|review|cleanup|list REPO_KEY [ISSUE] [PROMPT] [PR]}
repo_key=${2:?Repository key is required}
issue_number=${3:-}
prompt=${4:-}
pr_number=${5:-}
agent_name=${AGENT_NAME:?AGENT_NAME is required}
repo_url=${REPO_URL:?REPO_URL is required}

case "$agent_name" in claude|codex) ;; *) echo "AGENT_NAME must be claude or codex" >&2; exit 2 ;; esac
case "$repo_key" in *[!A-Za-z0-9_.-]*|'') echo "Invalid repository key" >&2; exit 2 ;; esac
case "$action" in list) ;; *) case "$issue_number" in *[!0-9]*|'') echo "ISSUE must be numeric" >&2; exit 2 ;; esac ;; esac
case "$action" in work|pr-work|discuss|discuss-read|review|cleanup|cancel|recover|list) ;; *) echo "Unknown action: $action" >&2; exit 2 ;; esac

root="/workspace/$repo_key"
state="/home/agent/.branch-valet/$repo_key"
if [ "$action" = cancel ]; then
  active_pid_file=/home/agent/.branch-valet/active.pid
  if [ -f "$active_pid_file" ]; then
    active_pid=$(cat "$active_pid_file")
    case "$active_pid" in *[!0-9]*|'') ;; *) kill -TERM "$active_pid" 2>/dev/null || true ;; esac
  fi
  for process in claude codex; do pkill -TERM -x "$process" 2>/dev/null || true; done
  exit 0
fi
if [ "$action" = recover ]; then
  active_pid_file=/home/agent/.branch-valet/active.pid
  if [ -f "$active_pid_file" ]; then
    active_pid=$(cat "$active_pid_file")
    case "$active_pid" in *[!0-9]*|'') ;; *) if [ "$active_pid" -gt 1 ] && [ "$active_pid" != "$$" ]; then kill -TERM "$active_pid" 2>/dev/null || true; fi ;; esac
  fi
  for process in claude codex; do pkill -TERM -x "$process" 2>/dev/null || true; done
  rm -f "$active_pid_file"
  exit 0
fi
if [ "$action" = list ]; then
  if [ -d "$state" ]; then
    find "$state" -type f \( -name 'issue-*-*.session' -o -name 'issue-*-*.active' \) -print | sed -E 's#^.*/issue-([0-9]+)-[^/]+\.(session|active)$#\1#' | sort -nu
  fi
  exit 0
fi

mkdir -p "$root" "$state"
mkdir -p /exchange/out/screenshots
if [ "$action" = cleanup ]; then
  if [ "$agent_name" = codex ]; then
    for kind in work review; do
      workdir="$root/issue-$issue_number-$kind"
      [ -d "$workdir" ] || continue
      ids=$(node -e 'const fs=require("node:fs"),path=require("node:path"),root="/home/agent/.codex/sessions",cwd=process.argv[1],ids=new Set();function walk(p){if(!fs.existsSync(p))return;for(const e of fs.readdirSync(p,{withFileTypes:true})){const f=path.join(p,e.name);if(e.isDirectory())walk(f);else if(e.isFile()&&e.name.endsWith(".jsonl")){try{const first=fs.readFileSync(f,"utf8").split(/\r?\n/,1)[0],x=JSON.parse(first);if(x.type==="session_meta"&&x.payload?.cwd===cwd&&x.payload?.id)ids.add(x.payload.id);}catch{}}}}walk(root);process.stdout.write([...ids].join("\n"))' "$workdir")
      printf '%s\n' "$ids" | while IFS= read -r id; do [ -n "$id" ] && codex delete "$id" --force >/dev/null 2>&1 || true; done
    done
  fi
  for session_file in "$state/issue-$issue_number-"*.session; do
    [ -f "$session_file" ] || continue
    session_id=$(cat "$session_file")
    if [ "$agent_name" = codex ] && [ -n "$session_id" ]; then
      codex delete "$session_id" --force >/dev/null 2>&1 || true
    elif [ "$agent_name" = claude ] && [ -n "$session_id" ]; then
      find /home/agent/.claude/projects -type f -name "$session_id.jsonl" -delete 2>/dev/null || true
      find /home/agent/.claude/projects -type d -name "$session_id" -prune -exec rm -rf {} + 2>/dev/null || true
    fi
    rm -f "$session_file"
  done
  rm -f "$state/issue-$issue_number-"*.active "$state/issue-$issue_number-"*.guide
  rm -rf "$root/issue-$issue_number-work" "$root/issue-$issue_number-review"
  exit 0
fi

guide=/opt/agent-guides/GUIDE.md
[ -r "$guide" ] || { echo "Cannot read $guide" >&2; exit 1; }

if [ "$action" = review ]; then
  [ -n "$pr_number" ] || { echo "PR number is required for review" >&2; exit 2; }
  case "$pr_number" in *[!0-9]*|'') echo "PR number must be numeric" >&2; exit 2 ;; esac
  kind=review
else
  kind=work
fi
workdir="$root/issue-$issue_number-$kind"
session_file="$state/issue-$issue_number-$kind.session"
active_file="$state/issue-$issue_number-$kind.active"
had_active_marker=false
if [ -f "$active_file" ]; then had_active_marker=true; fi
mkdir -p "$workdir"
# The dispatcher prepares every checkout from the host. No GitHub credential
# enters this container.
[ -d "$workdir/.git" ] || { echo "Missing checkout $workdir. Start this task from the dispatcher." >&2; exit 1; }
cd "$workdir"
if [ "$action" = pr-work ]; then action=work; fi
# A read-only discussion shares the checkout and the conversation of the issue, but
# its tools cannot change files.
read_only=false
if [ "$action" = discuss-read ]; then action=discuss; read_only=true; fi
if [ "$action" = work ] && [ -n "${DISPATCH_NPM_DIR:-}" ]; then
  deps=$DISPATCH_NPM_DIR
  printf '%s' "$deps" | grep -Eq '^/tmp/tmp[.][A-Za-z0-9]+$' || exit 1
  trap 'rm -rf -- "$deps"' EXIT
  cmp -s package.json "$deps/package.json" && cmp -s package-lock.json "$deps/package-lock.json" ||
    { echo "Dependency manifests differ from the base revision" >&2; exit 1; }
  if [ -e node_modules ] || [ -L node_modules ]; then
    test -z "$(git ls-files -- node_modules)" || exit 1
    mv node_modules "$deps/previous"
  fi
  cp -R "$deps/node_modules" ./node_modules
  echo "Prepared locked npm dependencies without lifecycle scripts."
fi
if [ "$had_active_marker" = false ]; then touch "$active_file"; fi

if [ -f "$session_file" ]; then session_id=$(cat "$session_file"); else session_id=; fi
# A saved session already has the guide, unless it changed since then.
guide_file="$state/issue-$issue_number-$kind.guide"
guide_version=$(cksum < "$guide")
resumable=$session_id
if [ "$agent_name" = claude ] && [ -n "$session_id" ] &&
  [ -z "$(find /home/agent/.claude/projects -type f -name "$session_id.jsonl" -print -quit 2>/dev/null)" ]; then resumable=; fi
if [ -n "$resumable" ] && [ -f "$guide_file" ] && [ "$(cat "$guide_file")" = "$guide_version" ]; then
  intro="The operating guide from the start of this session still applies. Read $guide again if you no longer have it."
else
  intro=$(cat "$guide")
  printf '%s' "$guide_version" > "$guide_file"
fi
prompt=$(printf '%s\n\n--- Dispatcher task instructions ---\n%s\n' "$intro" "$prompt")
active_pid_file=/home/agent/.branch-valet/active.pid
run_agent() {
  if command -v agent-usage >/dev/null 2>&1; then set -- agent-usage "$@"; fi
  "$@" &
  active_pid=$!
  printf '%s' "$active_pid" > "$active_pid_file"
  status=0
  wait "$active_pid" || status=$?
  rm -f "$active_pid_file"
  return "$status"
}
# For a discussion. run_agent starts its command in the background, where sh gives it
# /dev/null as input. An interactive screen needs the terminal, so it runs in front.
run_discussion() {
  status=0
  sh -c 'printf "%s" "$$" > "$1"; shift; exec "$@"' sh "$active_pid_file" "$@" || status=$?
  rm -f "$active_pid_file"
  return "$status"
}

# The dispatcher chooses the model and the effort of each turn. A resumed session
# would otherwise keep the ones it was saved with.
model=${AGENT_MODEL:-}
effort=${AGENT_EFFORT:-}
if [ "$agent_name" = claude ]; then
  if [ "$read_only" = true ]; then set -- claude --permission-mode default --tools Read,Grep,Glob --strict-mcp-config
  else set -- claude --dangerously-skip-permissions; fi
  if [ -n "$model" ]; then set -- "$@" --model "$model"; fi
  if [ -n "$effort" ]; then set -- "$@" --effort "$effort"; fi
  if [ -z "$session_id" ]; then
    session_id=$(node -e 'process.stdout.write(require("node:crypto").randomUUID())')
    printf '%s' "$session_id" > "$session_file"
  fi
  if [ "$action" = discuss ]; then
    if [ -n "$(find /home/agent/.claude/projects -type f -name "$session_id.jsonl" -print -quit 2>/dev/null)" ]; then
      run_discussion "$@" --resume "$session_id" "$prompt"; exit $?
    fi
    run_discussion "$@" --session-id "$session_id" "$prompt"; exit $?
  fi
  if [ -n "$(find /home/agent/.claude/projects -type f -name "$session_id.jsonl" -print -quit 2>/dev/null)" ]; then
    run_agent "$@" --resume "$session_id" -p "$prompt"; exit $?
  fi
  run_agent "$@" --session-id "$session_id" -p "$prompt"; exit $?
fi

set -- codex
if [ -n "$model" ]; then set -- "$@" -c "model=\"$model\""; fi
if [ -n "$effort" ]; then set -- "$@" -c "model_reasoning_effort=\"$effort\""; fi

# In edit mode a discussion can commit, like the edit discussion of a pull request. On
# its own Codex keeps .git read-only.
codex_discussion() {
  if [ "$read_only" = true ]; then
    run_discussion codex ${model:+-c "model=\"$model\""} ${effort:+-c "model_reasoning_effort=\"$effort\""} \
      -c 'approval_policy="never"' -c 'sandbox_mode="read-only"' "$@"
    return
  fi
  run_discussion codex ${model:+-c "model=\"$model\""} ${effort:+-c "model_reasoning_effort=\"$effort\""} \
    -c 'approval_policy="never"' -c 'sandbox_mode="workspace-write"' \
    -c 'sandbox_workspace_write.network_access=true' \
    -c "sandbox_workspace_write.writable_roots=[\"$workdir/.git\"]" "$@"
}

# Keep interactive sign-in and discussion separate from unattended turns.
if [ "$action" = discuss ] && [ -n "$session_id" ]; then
  codex_discussion resume "$session_id" "$prompt"
  exit $?
fi

# Put global options before exec so both kinds of resume get the same policy.
# Docker's internal network and Squid enforce egress for sandboxed commands.
if [ "$action" = review ]; then
  set -- "$@" -c 'approval_policy="never"' \
    -c 'permissions.dispatcher_review.extends=":read-only"' \
    -c 'permissions.dispatcher_review.network.enabled=true' \
    -c 'default_permissions="dispatcher_review"' exec
elif [ "$action" = work ]; then
  set -- "$@" -c 'approval_policy="never"' exec --sandbox workspace-write \
    -c 'sandbox_workspace_write.network_access=true' \
    -c "sandbox_workspace_write.writable_roots=[\"$workdir/.git\"]"
elif [ "$read_only" = true ]; then
  set -- "$@" -c 'approval_policy="never"' exec --sandbox read-only
else
  set -- "$@" exec
fi

if [ -n "$session_id" ]; then
  run_agent "$@" resume --json "$session_id" "$prompt"
  exit $?
fi

session_log=$(mktemp)
trap 'rm -f "$session_log"' EXIT
if [ "$had_active_marker" = true ]; then set -- "$@" resume --last; fi
status=0
run_agent "$@" --json "$prompt" > "$session_log" 2>&1 || status=$?
cat "$session_log"
session_id=$(node -e 'const fs=require("node:fs");let id="";for(const line of fs.readFileSync(process.argv[1],"utf8").split(/\r?\n/)){try{const x=JSON.parse(line);if(x.type==="thread.started"&&x.thread_id)id=x.thread_id;}catch{}}process.stdout.write(id)' "$session_log")
if [ -z "$session_id" ]; then echo "Codex did not return a session id; session cannot be resumed." >&2; exit 1; fi
printf '%s' "$session_id" > "$session_file"
if [ "$action" = discuss ] && [ "$status" -eq 0 ]; then codex_discussion resume "$session_id"; exit $?; fi
exit "$status"
