#!/bin/sh
set -eu

action=${1:?Usage: agent-entrypoint work|pr-work|discuss|review|cleanup|list REPO_KEY [ISSUE] [PROMPT] [PR]}
repo_key=${2:?Repository key is required}
issue_number=${3:-}
prompt=${4:-}
pr_number=${5:-}
agent_name=${AGENT_NAME:?AGENT_NAME is required}
repo_url=${REPO_URL:?REPO_URL is required}

case "$agent_name" in claude|codex) ;; *) echo "AGENT_NAME must be claude or codex" >&2; exit 2 ;; esac
case "$repo_key" in *[!A-Za-z0-9_.-]*|'') echo "Invalid repository key" >&2; exit 2 ;; esac
case "$action" in list) ;; *) case "$issue_number" in *[!0-9]*|'') echo "ISSUE must be numeric" >&2; exit 2 ;; esac ;; esac
case "$action" in work|pr-work|discuss|review|cleanup|cancel|recover|list) ;; *) echo "Unknown action: $action" >&2; exit 2 ;; esac

root="/workspace/$repo_key"
state="/home/agent/.issue-dispatcher/$repo_key"
if [ "$action" = cancel ]; then
  active_pid_file=/home/agent/.issue-dispatcher/active.pid
  if [ -f "$active_pid_file" ]; then
    active_pid=$(cat "$active_pid_file")
    case "$active_pid" in *[!0-9]*|'') ;; *) kill -TERM "$active_pid" 2>/dev/null || true ;; esac
  fi
  for process in claude codex; do pkill -TERM -x "$process" 2>/dev/null || true; done
  exit 0
fi
if [ "$action" = recover ]; then
  active_pid_file=/home/agent/.issue-dispatcher/active.pid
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
  rm -f "$state/issue-$issue_number-"*.active
  rm -rf "$root/issue-$issue_number-work" "$root/issue-$issue_number-review"
  exit 0
fi

if [ "$agent_name" = claude ]; then guide=/opt/agent-guides/CLAUDE.md; else guide=/opt/agent-guides/CODEX.md; fi
prompt=$(cat "$guide"; printf '\n\n--- Dispatcher task instructions ---\n%s\n' "$prompt")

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
if [ "${DISPATCH_PHASE:-}" = turn ]; then
  cd "$workdir"
  action=work
else
gh auth setup-git
if [ ! -d "$workdir/.git" ]; then
  git clone "$repo_url" "$workdir"
fi
cd "$workdir"

if [ "$action" = pr-work ]; then
  branch=$pr_number
  expected=${6:?Missing PR head SHA}
  git check-ref-format "refs/heads/$branch"
  default=$(git symbolic-ref --short refs/remotes/origin/HEAD)
  [ "origin/$branch" != "$default" ] || { echo "Refusing default branch" >&2; exit 1; }
  git fetch origin "refs/heads/$branch"
  [ "$(git rev-parse FETCH_HEAD)" = "$expected" ] || { echo "PR branch moved" >&2; exit 1; }
  if [ -n "$(git status --porcelain)" ]; then
    [ "${DISPATCH_PR_EDIT:-}" = 1 ] && [ "$(git branch --show-current)" = "$branch" ] ||
      { echo "PR workspace has unsaved changes" >&2; exit 1; }
    # Resume in place only. The ancestry check below still applies.
  elif git show-ref --verify --quiet "refs/heads/$branch"; then
    git switch -- "$branch"
    git merge --ff-only "$expected"
  else
    git switch -c "$branch" "$expected"
  fi
  git merge-base --is-ancestor "$expected" HEAD || { echo "PR workspace diverged" >&2; exit 1; }
  action=work
elif [ "$action" = review ]; then
  git fetch origin "+refs/pull/$pr_number/head:refs/remotes/origin/pr-$pr_number"
  if git show-ref --verify --quiet "refs/heads/review/pr-$pr_number"; then
    git switch "review/pr-$pr_number"
    git reset --hard "origin/pr-$pr_number"
  else
    git switch -c "review/pr-$pr_number" "origin/pr-$pr_number"
  fi
else
  branch="agent/issue-$issue_number"
  if git show-ref --verify --quiet "refs/heads/$branch"; then
    git switch "$branch"
    git fetch origin "$branch" >/dev/null 2>&1 || true
  elif git show-ref --verify --quiet "refs/remotes/origin/$branch"; then
    git switch -c "$branch" --track "origin/$branch"
  elif git ls-remote --exit-code --heads origin "$branch" >/dev/null 2>&1; then
    git fetch origin "$branch"
    git switch --track -c "$branch" "origin/$branch"
  else
    git switch -c "$branch"
  fi
fi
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
if [ "${DISPATCH_PHASE:-}" = prepare ]; then
  git config user.name "Issue Dispatcher"
  git config user.email "issue-dispatcher@users.noreply.github.com"
  exit 0
fi
fi
if [ "$had_active_marker" = false ]; then touch "$active_file"; fi

if [ -f "$session_file" ]; then session_id=$(cat "$session_file"); else session_id=; fi
active_pid_file=/home/agent/.issue-dispatcher/active.pid
run_agent() {
  "$@" &
  active_pid=$!
  printf '%s' "$active_pid" > "$active_pid_file"
  status=0
  wait "$active_pid" || status=$?
  rm -f "$active_pid_file"
  return "$status"
}

if [ "$agent_name" = claude ]; then
  if [ -z "$session_id" ]; then
    session_id=$(node -e 'process.stdout.write(require("node:crypto").randomUUID())')
    printf '%s' "$session_id" > "$session_file"
  fi
  if [ "$action" = discuss ]; then
    if [ -n "$(find /home/agent/.claude/projects -type f -name "$session_id.jsonl" -print -quit 2>/dev/null)" ]; then
      run_agent claude --dangerously-skip-permissions --resume "$session_id" "$prompt"; exit $?
    fi
    run_agent claude --dangerously-skip-permissions --session-id "$session_id" "$prompt"; exit $?
  fi
  if [ -n "$(find /home/agent/.claude/projects -type f -name "$session_id.jsonl" -print -quit 2>/dev/null)" ]; then
    run_agent claude --dangerously-skip-permissions --resume "$session_id" -p "$prompt"; exit $?
  fi
  run_agent claude --dangerously-skip-permissions --session-id "$session_id" -p "$prompt"; exit $?
fi

# Keep interactive sign-in and discussion separate from unattended turns.
if [ "$action" = discuss ] && [ -n "$session_id" ]; then
  run_agent codex resume "$session_id" "$prompt"
  exit $?
fi

# Put global options before exec so both kinds of resume get the same policy.
# Docker's internal network and Squid enforce egress for sandboxed commands.
if [ "$action" = review ]; then
  set -- codex -c 'approval_policy="never"' \
    -c 'permissions.dispatcher_review.extends=":read-only"' \
    -c 'permissions.dispatcher_review.network.enabled=true' \
    -c 'default_permissions="dispatcher_review"' exec
elif [ "$action" = work ]; then
  set -- codex -c 'approval_policy="never"' exec --sandbox workspace-write \
    -c 'sandbox_workspace_write.network_access=true' \
    -c "sandbox_workspace_write.writable_roots=[\"$workdir/.git\"]"
else
  set -- codex exec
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
if [ "$action" = discuss ] && [ "$status" -eq 0 ]; then run_agent codex resume "$session_id"; exit $?; fi
exit "$status"
