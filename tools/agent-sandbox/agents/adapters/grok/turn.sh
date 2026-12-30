set -- grok
if [ -n "$model" ]; then set -- "$@" --model "$model"; fi
if [ -n "$effort" ]; then set -- "$@" --effort "$effort"; fi
if [ "$read_only" = true ]; then
  # search_tool and use_tool reach MCP servers, and --tools alone does not remove them.
  set -- "$@" --tools read_file,grep,list_dir --disallowed-tools search_tool,use_tool --disable-web-search --no-subagents
elif [ "$action" = review ]; then
  # A review needs commands for the diff and the browser. Its checkout is never published.
  set -- "$@" --always-approve --disallowed-tools write,search_replace
else
  set -- "$@" --always-approve
fi
if [ -z "$session_id" ]; then
  session_id=$(node -e 'process.stdout.write(require("node:crypto").randomUUID())')
  printf '%s' "$session_id" > "$session_file"
fi
# A session that it does not find here, it looks for on xAI's server.
if [ -n "$(find /home/agent/.grok/sessions -mindepth 2 -maxdepth 2 -type d -name "$session_id" -print -quit 2>/dev/null)" ]; then
  set -- "$@" --resume "$session_id"
else
  set -- "$@" --session-id "$session_id"
fi
if [ "$action" = discuss ]; then run_discussion "$@" "$prompt"; exit $?; fi
run_agent "$@" -p "$prompt"; exit $?
