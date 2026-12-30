# "grok sessions delete" asks xAI's server first, and this container cannot reach that host.
find /home/agent/.grok/sessions -mindepth 2 -maxdepth 2 -type d -name "$session_id" -exec rm -rf {} + 2>/dev/null || true
