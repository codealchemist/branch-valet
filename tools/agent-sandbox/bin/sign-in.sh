#!/bin/sh
# Opens the sign-in of one agent in this terminal. What it saves stays in a Docker volume.
set -eu

agent=${1:?Usage: sign-in.sh AGENT}
tool_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
runtime="$tool_dir/bin/agent-runtime.sh"
facts=$(node "$tool_dir/../../src/agent-facts.mjs" "$agent") || exit 2
eval "$facts"

if [ ! -t 0 ] || [ ! -t 1 ]; then
  echo "Run this setup from an interactive terminal so you can complete the sign-in." >&2
  exit 2
fi

# Most agents keep their sign-in in the home volume of their container.
if [ -z "$auth_target" ]; then
  container="branch-valet-agent-$agent"
  "$runtime" start "$agent"
  echo "Sign in to $agent. If the browser does not return automatically, follow the instructions of the tool to paste the login code here." >&2
  # The words come from the adapter and have no quotes or spaces.
  # shellcheck disable=SC2086
  docker exec --interactive --tty "$container" $sign_in
  # shellcheck disable=SC2086
  docker exec "$container" $sign_in_check >/dev/null
  echo "The $agent sign-in is stored in the persistent Docker home volume of its container." >&2
  exit 0
fi

# Others have a volume only for the sign-in. It is filled before their container uses it.
image="branch-valet-agent-$agent:local"
proxy_image=${AGENT_SANDBOX_PROXY_IMAGE:-branch-valet-egress-proxy:$agent}
name="$agent-auth-setup-$(date +%s)"
internal_network="$name-internal"
egress_network="$name-egress"
proxy="$name-proxy"
proxy_url=http://agent-egress:3128
auth_host=${auth_domain%% *}

if [ "$account_volume" = "branch-valet-$agent-auth" ] && docker volume inspect "issue-dispatcher-$agent-auth" >/dev/null 2>&1 &&
  ! docker volume inspect "$account_volume" >/dev/null 2>&1; then
  echo "Old sign-in found. Run branch-valet migrate first." >&2
  exit 1
fi

"$runtime" build "$agent"
docker volume create "$account_volume" >/dev/null
docker run --rm --user 0 --entrypoint sh --mount "type=volume,source=$account_volume,target=/auth" \
  "$image" -c 'chown 10001:10001 /auth'
docker network create --internal "$internal_network" >/dev/null
docker network create "$egress_network" >/dev/null
cleanup() {
  exit_status=$?
  if [ "$exit_status" -ne 0 ]; then
    echo "The $agent sign-in failed. Log of its proxy:" >&2
    docker logs "$proxy" >&2 2>/dev/null || true
  fi
  docker rm --force "$proxy" >/dev/null 2>&1 || true
  docker network rm "$internal_network" "$egress_network" >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM
docker run --detach --name "$proxy" --network "$egress_network" \
  --read-only --tmpfs /tmp:rw,noexec,nosuid,size=32m,uid=13,gid=13 \
  --cap-drop ALL --security-opt no-new-privileges:true "$proxy_image" >/dev/null
docker network connect --alias agent-egress "$internal_network" "$proxy"
echo "Waiting for the restricted proxy to reach ${auth_host}…" >&2
proxy_ready=false
attempt=0
while [ "$attempt" -lt 20 ]; do
  if docker run --rm --network "$internal_network" --entrypoint curl \
    --env "HTTPS_PROXY=$proxy_url" --env "https_proxy=$proxy_url" \
    "$image" --silent --show-error --output /dev/null --connect-timeout 2 --max-time 4 \
    --proxy "$proxy_url" "https://$auth_host/" >/dev/null 2>&1; then
    proxy_ready=true
    break
  fi
  attempt=$((attempt + 1))
  sleep 1
done
if [ "$proxy_ready" != true ]; then
  echo "The restricted proxy could not reach $auth_host. Check the proxy log above and host network access, then retry." >&2
  exit 1
fi
echo "Complete the sign-in shown by $agent. It is stored in the Docker volume $account_volume." >&2
# shellcheck disable=SC2086
docker run --rm --interactive --tty --network "$internal_network" \
  --read-only --tmpfs /tmp:rw,noexec,nosuid,size=128m \
  --tmpfs /home/agent:rw,nosuid,size=128m,uid=10001,gid=10001 \
  --mount "type=volume,source=$account_volume,target=$auth_target" \
  --cap-drop ALL --security-opt no-new-privileges:true --pids-limit 128 --memory 2g --cpus 2 \
  --env HOME=/home/agent \
  --env "HTTPS_PROXY=$proxy_url" --env "HTTP_PROXY=$proxy_url" --env "ALL_PROXY=$proxy_url" \
  --env "https_proxy=$proxy_url" --env "http_proxy=$proxy_url" --env "all_proxy=$proxy_url" \
  --env NO_PROXY=localhost,127.0.0.1 --env no_proxy=localhost,127.0.0.1 \
  --entrypoint "${sign_in%% *}" "$image" ${sign_in#* }
echo "The $agent sign-in is stored in the Docker volume $account_volume." >&2
# Its container gets the volume when it starts.
"$runtime" start "$agent"
