set -- ollama --provider ollama --offline --no-approve
if [ -n "$model" ]; then set -- "$@" --model "$model"; fi
if [ -n "$effort" ]; then set -- "$@" --thinking "$effort"; fi
if [ "$read_only" = true ]; then
  set -- "$@" --tools read,grep,find,ls --exclude-tools bash,edit,write,mcp__* --no-mcp
elif [ "$action" = review ]; then
  # A review needs commands for the diff and the browser. Its checkout is never published.
  set -- "$@" --tools read,grep,find,ls,bash --exclude-tools edit,write --no-mcp
else
  set -- "$@" --tools read,bash,edit,write,grep,find,ls --no-mcp
fi
if [ -z "$session_id" ]; then
  session_id=$(node -e 'process.stdout.write(require("node:crypto").randomUUID())')
  printf '%s' "$session_id" > "$session_file"
fi
set -- "$@" --session-id "$session_id"
if [ "$action" = discuss ]; then run_discussion "$@" "$prompt"; exit $?; fi
run_agent "$@" --print "$prompt"; exit $?
