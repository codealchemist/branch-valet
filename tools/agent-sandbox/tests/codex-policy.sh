#!/bin/sh
# Run only in an isolated test container with writable, empty workspace and home.
set -eu
base=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
sh -n "$base/container/agent-entrypoint.sh"
sh -n "$base/bin/agent-runtime.sh"
node --check "$base/bin/prepare-codex-npm.mjs"
export CODEX_HOME=/home/agent/.codex HOME=/home/agent AGENT_NAME=codex
export REPO_URL=/home/agent/fixture # Checkouts are cloned here because the host prepares them in production.
mkdir "$CODEX_HOME" "$REPO_URL" /home/agent/bin
cd "$REPO_URL"
git init -q
git config user.email fixture@example.invalid
git config user.name Fixture
echo '{}' > package.json
echo '{}' > package-lock.json
git add package*.json
git commit -qm base
export PATH=/home/agent/bin:$PATH
cat > "$CODEX_HOME/config.toml" <<'TOML'
model_provider = "fixture"
model = "gpt-5.4"
[model_providers.fixture]
name = "fixture"
base_url = "http://127.0.0.1:8891/v1"
wire_api = "responses"
requires_openai_auth = false
TOML
python3 "$base/tests/codex-fixture.py" 2>/dev/null &
server=$!
trap 'kill "$server" 2>/dev/null || true' EXIT
sleep 0.3
run(){
 timeout 45 sh "$base/container/agent-entrypoint.sh" "$1" demo 6 'fixture request' 9
}
deps=$(mktemp -d)
cp package*.json "$deps/"
mkdir "$deps/node_modules"
touch "$deps/node_modules/sample"
export DISPATCH_NPM_DIR="$deps"
for kind in work review; do git clone -q "$REPO_URL" "/workspace/demo/issue-6-$kind"; done
run work
unset DISPATCH_NPM_DIR
cd /workspace/demo/issue-6-work
test -e node_modules/sample
id=$(cat /home/agent/.issue-dispatcher/demo/issue-6-work.session)
timeout 45 codex exec -s read-only -c 'approval_policy="on-request"' resume --json "$id" baseline
run work
run review
python3 - <<'PY'
from pathlib import Path
import json
turns={}
for f in Path('/home/agent/.codex/sessions').rglob('*.jsonl'):
 for line in f.read_text().splitlines():
  r=json.loads(line)
  if r['type']=='turn_context':
   p=r['payload']
   turns.setdefault(p['cwd'],[]).append((p['approval_policy'],p['sandbox_policy']))
work=turns['/workspace/demo/issue-6-work']
assert len(work)==3 and work[1][0]=='on-request',work
for policy,sandbox in [work[0],work[2]]:
 assert policy=='never' and sandbox['type']=='workspace-write' and sandbox['network_access'],work
 assert sandbox['writable_roots']==['/workspace/demo/issue-6-work/.git'],work
review=turns['/workspace/demo/issue-6-review']
assert review==[('never',{'type':'read-only','network_access':True})],review
print('PASS fresh, resumed and review Codex policy')
PY
codex sandbox -c 'sandbox_mode="workspace-write"' -c sandbox_workspace_write.network_access=true -c "sandbox_workspace_write.writable_roots=[\"$PWD/.git\"]" -- sh -ec '
  touch edited; git add edited
  curl -fsS http://127.0.0.1:8891 >/dev/null
  if touch ../outside 2>/dev/null; then exit 1; fi'
echo 'PASS scoped worktree, Git writes and network'
