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
