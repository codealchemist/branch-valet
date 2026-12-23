#!/bin/sh
set -eu

tool_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
image=${AGENT_SANDBOX_IMAGE:-branch-valet-agent-sandbox:local}
proxy_image=${AGENT_SANDBOX_PROXY_IMAGE:-branch-valet-egress-proxy:codex}
auth_volume=${CODEX_AUTH_VOLUME:-branch-valet-codex-auth}
container="codex-auth-setup-$(date +%s)"
internal_network="${container}-internal"
egress_network="${container}-egress"
proxy="${container}-proxy"
proxy_host=agent-egress
proxy_url="http://$proxy_host:3128"

if [ ! -t 0 ] || [ ! -t 1 ]; then
  echo "Run this setup from an interactive terminal so you can enter the one-time device code." >&2
  exit 2
fi

if [ -z "${CODEX_AUTH_VOLUME:-}" ] && docker volume inspect issue-dispatcher-codex-auth >/dev/null 2>&1 &&
  ! docker volume inspect "$auth_volume" >/dev/null 2>&1; then
  echo "Old sign-in found. Run npm run migrate first." >&2
  exit 1
fi

docker build --tag "$image" --file "$tool_dir/Dockerfile" "$tool_dir"
docker build --build-arg MODEL_DOMAIN=api.openai.com --build-arg AUTH_DOMAIN=auth.openai.com \
  --build-arg SERVICE_DOMAIN=chatgpt.com \
  --tag "$proxy_image" --file "$tool_dir/proxy.Dockerfile" "$tool_dir"
docker volume create "$auth_volume" >/dev/null
docker run --rm --user 0 --entrypoint sh --mount "type=volume,source=$auth_volume,target=/auth" \
  "$image" -c 'chown 10001:10001 /auth'
docker network create --internal "$internal_network" >/dev/null
docker network create "$egress_network" >/dev/null
cleanup() {
  exit_status=$?
  if [ "$exit_status" -ne 0 ]; then
    echo "Codex setup failed; egress proxy log follows:" >&2
    docker logs "$proxy" >&2 2>/dev/null || true
  fi
  docker rm --force "$proxy" >/dev/null 2>&1 || true
  docker network rm "$internal_network" "$egress_network" >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM
docker run --detach --name "$proxy" --network "$egress_network" \
  --read-only --tmpfs /tmp:rw,noexec,nosuid,size=32m,uid=13,gid=13 \
  --cap-drop ALL --security-opt no-new-privileges:true "$proxy_image" >/dev/null
docker network connect --alias "$proxy_host" "$internal_network" "$proxy"
echo "Waiting for the restricted proxy to reach auth.openai.com…" >&2
proxy_ready=false
attempt=0
while [ "$attempt" -lt 20 ]; do
  if docker run --rm --network "$internal_network" --entrypoint curl \
    --env "HTTPS_PROXY=$proxy_url" --env "https_proxy=$proxy_url" \
    "$image" --silent --show-error --output /dev/null --connect-timeout 2 --max-time 4 \
    --proxy "$proxy_url" https://auth.openai.com/ >/dev/null 2>&1; then
    proxy_ready=true
    break
  fi
  attempt=$((attempt + 1))
  sleep 1
done
if [ "$proxy_ready" != true ]; then
  echo "The restricted proxy could not reach auth.openai.com. Check the proxy log above and host network access, then retry." >&2
  exit 1
fi
echo "Complete the ChatGPT device sign-in shown by Codex. Credentials will be stored in Docker volume: $auth_volume" >&2
docker run --rm --interactive --tty --network "$internal_network" \
  --read-only --tmpfs /tmp:rw,noexec,nosuid,size=128m \
  --tmpfs /home/agent:rw,nosuid,size=128m,uid=10001,gid=10001 \
  --mount "type=volume,source=$auth_volume,target=/home/agent/.codex" \
  --cap-drop ALL --security-opt no-new-privileges:true --pids-limit 128 --memory 2g --cpus 2 \
  --env HOME=/home/agent --env CODEX_HOME=/home/agent/.codex \
  --env "HTTPS_PROXY=$proxy_url" --env "HTTP_PROXY=$proxy_url" --env "ALL_PROXY=$proxy_url" \
  --env "https_proxy=$proxy_url" --env "http_proxy=$proxy_url" --env "all_proxy=$proxy_url" \
  --env NO_PROXY=localhost,127.0.0.1 --env no_proxy=localhost,127.0.0.1 \
  --entrypoint codex "$image" login --device-auth
echo "Codex ChatGPT login is stored in Docker volume $auth_volume. Use the same CODEX_AUTH_VOLUME value for future runs if you changed it." >&2
