if [ -n "$session_id" ] &&
  [ -z "$(find /home/agent/.grok/sessions -mindepth 2 -maxdepth 2 -type d -name "$session_id" -print -quit 2>/dev/null)" ]; then resumable=; fi
