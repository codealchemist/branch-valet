#!/bin/sh
# Disposable fixture. No GitHub or model credentials, no external remotes.
set -eu
base=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
image=issue-dispatcher-agent-sandbox:local
tmp=$(mktemp -d)
name=gate-smoke-$$
trap 'docker rm -f "$name" >/dev/null 2>&1 || true; rm -rf "$tmp"' EXIT
export GH_TOKEN=fixture HOME_FIXTURE="$tmp" DISPATCH_STATE_DIR="$tmp"
mkdir "$tmp/bin"
cat > "$tmp/bin/gh" <<'STUB'
#!/bin/sh
case "$*" in
 "repo view "*) echo '{"defaultBranchRef":{"name":"main"}}';;
 "api repos/demo/sample/commits/main") echo "{\"sha\":\"$BASE_SHA\"}";;
 *contents/package-lock*) cat "$HOME_FIXTURE/package-lock.json";;
 *contents/package.json*) cat "$HOME_FIXTURE/package.json";;
 "pr list "*) echo '[]';;
 "pr create "*|"issue edit "*) echo "$*" >> "$HOME_FIXTURE/publication";;
 *) echo "unexpected gh request" >&2; exit 1;;
esac
STUB
cat > "$tmp/claude" <<'STUB'
#!/bin/sh
set -eu
test -z "${GH_TOKEN:-}"
if [ -f approval-test ]; then
  if [ ! -e .git/requested ]; then
    touch .git/requested
    npm pkg set scripts.demo="echo fixture"
    git commit -am "Add demo command"
    echo '[{"name":"is-number","version":"7.0.0","reason":"Test numbers"},{"name":"left-pad","version":"1.3.0","reason":"Align output"}]' > .git/dispatcher-dependencies.json
    exit 0
  fi
  if [ "$(cat attempt)" = 0 ]; then echo "$*" | grep -q 'Use native padding'; fi
  test -e node_modules/is-number/package.json
  test ! -e node_modules/left-pad
  git add package*.json
fi
attempt=$(cat attempt)
if [ "$attempt" -gt 0 ]; then echo "$*" | grep -q 'fixture-failure'; fi
echo $((attempt+1)) > attempt
git commit -am "attempt $((attempt+1))"
echo 'Fixture summary' > .git/dispatcher-ready
STUB
cp "$base/tools/agent-sandbox/container/agent-entrypoint.sh" "$tmp/entry"
chmod +x "$tmp/bin/gh" "$tmp/entry" "$tmp/claude"
echo '{"name":"fixture","version":"1.0.0","scripts":{"check":"grep -q 3 attempt || (echo fixture-failure && exit 1)"}}' > "$tmp/package.json"
echo '{"name":"fixture","version":"1.0.0","lockfileVersion":3,"packages":{"":{"name":"fixture","version":"1.0.0"}}}' > "$tmp/package-lock.json"
docker run -d --network none --pull=never --name "$name" --entrypoint sleep "$image" infinity >/dev/null
docker cp "$tmp/entry" "$name:/usr/local/bin/agent-entrypoint"
docker cp "$tmp/claude" "$name:/usr/local/bin/claude"
docker cp "$tmp/package.json" "$name:/tmp/package.json"
docker cp "$tmp/package-lock.json" "$name:/tmp/package-lock.json"
docker exec -e APPROVAL_TEST="${APPROVAL_TEST:-}" "$name" sh -ec '
  git config --global url.file:///tmp/remote.insteadOf https://github.com/demo/sample.git
  mkdir /tmp/src; cd /tmp/src
  git init -q -b main; cp /tmp/package*.json .
  echo node_modules > .gitignore; echo 0 > attempt
  if [ -n "$APPROVAL_TEST" ]; then touch approval-test; fi
  git add .; git -c user.name=test -c user.email=test@example.invalid commit -qm base
  git clone -q --bare . /tmp/remote'
BASE_SHA=$(docker exec "$name" git -C /tmp/src rev-parse HEAD)
export BASE_SHA
if [ -n "${APPROVAL_TEST:-}" ]; then
  if PATH="$tmp/bin:$PATH" node "$base/src/implementation.mjs" "$name" "$image" sample work claude demo/sample 8 fixture; then exit 1; fi
  test ! -e "$tmp/publication"
  (cd "$base"; node --input-type=module -e '
    import {workflow} from "./src/workflow.mjs";
    import {decide} from "./src/approvals.mjs";
    const store=workflow("demo/sample",8);
    const state=store.read();
    if(state.pending?.kind!=="security"||!state.pending.items[0].includes("demo"))throw Error(state.reason);
    decide(store,state.pending.id,new Set([0]),"");
  ')
  export DISPATCH_MANUAL=1
  if PATH="$tmp/bin:$PATH" node "$base/src/implementation.mjs" "$name" "$image" sample work claude demo/sample 8 fixture; then exit 1; fi
  test ! -e "$tmp/publication"
  (cd "$base"; node --input-type=module -e '
    import {workflow} from "./src/workflow.mjs";
    import {decide} from "./src/approvals.mjs";
    const store=workflow("demo/sample",8);
    const state=store.read();
    if(state.pending?.kind!=="dependencies"||state.failures!==0)throw Error(state.reason);
    decide(store,state.pending.id,new Set([0]),"Use native padding");
  ')
  export DISPATCH_MANUAL=1
fi
PATH="$tmp/bin:$PATH" node "$base/src/implementation.mjs" "$name" "$image" sample work claude demo/sample 8 fixture
grep -q 'pr create' "$tmp/publication"
test "$(docker exec "$name" git -C /tmp/remote show agent/issue-8:attempt)" = 3
