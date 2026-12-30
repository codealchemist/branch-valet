find /home/agent/.claude/projects -type f -name "$session_id.jsonl" -delete 2>/dev/null || true
find /home/agent/.claude/projects -type d -name "$session_id" -prune -exec rm -rf {} + 2>/dev/null || true
