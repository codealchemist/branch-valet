#!/bin/sh
set -eu

action=${1:?Usage: agent-entrypoint work|pr-work|discuss|discuss-read|review|cleanup|list REPO_KEY [ISSUE] [PROMPT] [PR]}
repo_key=${2:?Repository key is required}
issue_number=${3:-}
prompt=${4:-}
pr_number=${5:-}
agent_name=${AGENT_NAME:?AGENT_NAME is required}
repo_url=${REPO_URL:?REPO_URL is required}

case "$agent_name" in *[!a-z0-9-]*|'') exit 2 ;; esac
adapter=/opt/agent-guides/adapters/$agent_name
[ -f "$adapter/turn.sh" ] || exit 2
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
  pkill -TERM -x "$agent_name" 2>/dev/null || true
  exit 0
fi
if [ "$action" = recover ]; then
  active_pid_file=/home/agent/.branch-valet/active.pid
  if [ -f "$active_pid_file" ]; then
    active_pid=$(cat "$active_pid_file")
    case "$active_pid" in *[!0-9]*|'') ;; *) if [ "$active_pid" -gt 1 ] && [ "$active_pid" != "$$" ]; then kill -TERM "$active_pid" 2>/dev/null || true; fi ;; esac
  fi
  pkill -TERM -x "$agent_name" 2>/dev/null || true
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
  if [ -f "$adapter/cleanup-work.sh" ]; then . "$adapter/cleanup-work.sh"; fi
  for session_file in "$state/issue-$issue_number-"*.session; do
    [ -f "$session_file" ] || continue
    session_id=$(cat "$session_file")
    if [ -n "$session_id" ] && [ -f "$adapter/forget.sh" ]; then . "$adapter/forget.sh"; fi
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
if [ -f "$adapter/check-session.sh" ]; then . "$adapter/check-session.sh"; fi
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
. "$adapter/turn.sh"
