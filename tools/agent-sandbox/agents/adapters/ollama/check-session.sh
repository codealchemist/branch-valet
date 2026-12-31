if [ -n "$session_id" ] &&
  [ -z "$(find /home/agent/.ollama/sessions -type f -name "*_${session_id}.jsonl" -print -quit 2>/dev/null)" ]; then resumable=; fi
