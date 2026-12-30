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
