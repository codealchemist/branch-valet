# A review and a read-only discussion cannot change files.
if [ "$action" = review ] || [ "$read_only" = true ]; then set -- test-agent --read-only; else set -- test-agent; fi
if [ -n "$model" ]; then set -- "$@" --model "$model"; fi
if [ -n "$effort" ]; then set -- "$@" --effort "$effort"; fi
if [ -z "$session_id" ]; then
  session_id=$(node -e 'process.stdout.write(require("node:crypto").randomUUID())')
  printf '%s' "$session_id" > "$session_file"
fi
if [ "$action" = discuss ]; then run_discussion "$@" --session "$session_id" "$prompt"; exit $?; fi
run_agent "$@" --session "$session_id" "$prompt"; exit $?
