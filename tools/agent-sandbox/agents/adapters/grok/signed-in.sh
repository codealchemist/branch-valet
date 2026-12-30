# "grok models" ends with 0 also without a sign-in. Its first line says which it is.
timeout 20 grok models 2>/dev/null | grep -q '^You are logged in'
