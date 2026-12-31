#!/bin/sh
# Prints the local models as one JSON line, for listModels.read.
set -eu
export NODE_USE_ENV_PROXY=1
node /opt/agent-guides/adapters/ollama/refresh-models.mjs
node -e '
const models=JSON.parse(require("fs").readFileSync((process.env.PI_CODING_AGENT_DIR||"/home/agent/.ollama")+"/models.json","utf8")).providers.ollama.models;
const usual=models[0]&&models[0].id;
console.log(JSON.stringify({models:models.map(item=>({id:item.id,name:item.id,efforts:["low","medium","high","xhigh","max"],usual:item.id===usual}))}));
'
