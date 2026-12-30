if [ -n "$session_id" ] &&
  [ -z "$(find /home/agent/.claude/projects -type f -name "$session_id.jsonl" -print -quit 2>/dev/null)" ]; then resumable=; fi
