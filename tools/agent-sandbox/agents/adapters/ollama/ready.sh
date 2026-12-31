#!/bin/sh
# Succeeds when Ollama on this computer answers and has a local model.
set -eu
export NODE_USE_ENV_PROXY=1
node /opt/agent-guides/adapters/ollama/refresh-models.mjs
echo "Ollama is ready."
