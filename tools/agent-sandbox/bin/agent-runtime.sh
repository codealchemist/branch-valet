#!/bin/sh
set -eu

tool_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
image=${AGENT_SANDBOX_IMAGE:-issue-dispatcher-agent-sandbox:local}
action=${1:?Usage: agent-runtime.sh status|start|stop|work|pr-work|discuss|review|cleanup|list AGENT ...}
agent=${2:?Agent must be claude or codex}
case "$agent" in claude|codex) ;; *) echo "Agent must be claude or codex" >&2; exit 2 ;; esac

container="issue-dispatcher-agent-$agent"
proxy="issue-dispatcher-proxy-$agent"
internal_network="issue-dispatcher-agent-$agent-internal"
egress_network="issue-dispatcher-agent-$agent-egress"
workspace_volume="issue-dispatcher-agent-$agent-workspace"
home_volume="issue-dispatcher-agent-$agent-home"
exchange_volume="issue-dispatcher-agent-$agent-exchange"
proxy_image=${AGENT_SANDBOX_PROXY_IMAGE:-issue-dispatcher-egress-proxy:$agent}
proxy_url=http://agent-egress:3128
repo_key_for() { node -e 'process.stdout.write(require("node:crypto").createHash("sha256").update(process.argv[1]).digest("hex").slice(0,20))' "$1"; }
source_fingerprint() { node -e 'const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto"),files=[];function walk(p){const st=fs.statSync(p);if(st.isDirectory())for(const n of fs.readdirSync(p))walk(path.join(p,n));else files.push(p)}for(const p of process.argv.slice(1))walk(p);files.sort();const h=crypto.createHash("sha256");for(const f of files){h.update(f);h.update(fs.readFileSync(f));}process.stdout.write(h.digest("hex"))' "$@"; }

if [ "$agent" = claude ]; then
  model_domain=api.anthropic.com; auth_domain="claude.ai platform.claude.com"; service_domain=invalid.invalid
else
  model_domain=api.openai.com; auth_domain=auth.openai.com; service_domain=chatgpt.com
fi

build_images() {
  agent_fingerprint=$(source_fingerprint "$tool_dir/Dockerfile" "$tool_dir/container" "$tool_dir/agents")
  agent_image_fingerprint=$(docker image inspect --format '{{index .Config.Labels "io.issue-dispatcher.agent-source"}}' "$image" 2>/dev/null || true)
  if [ "$agent_fingerprint" != "$agent_image_fingerprint" ]; then
    docker build --label "io.issue-dispatcher.agent-source=$agent_fingerprint" --tag "$image" --file "$tool_dir/Dockerfile" "$tool_dir"
  fi
  proxy_fingerprint=$(source_fingerprint "$tool_dir/proxy.Dockerfile" "$tool_dir/proxy")
  proxy_fingerprint=$(node -e 'process.stdout.write(require("node:crypto").createHash("sha256").update(process.argv.slice(1).join("\n")).digest("hex"))' "$proxy_fingerprint" "$model_domain" "$auth_domain" "$service_domain")
  proxy_image_fingerprint=$(docker image inspect --format '{{index .Config.Labels "io.issue-dispatcher.proxy-source"}}' "$proxy_image" 2>/dev/null || true)
  if [ "$proxy_fingerprint" != "$proxy_image_fingerprint" ]; then
    docker build --build-arg "MODEL_DOMAIN=$model_domain" --build-arg "AUTH_DOMAIN=$auth_domain" \
      --build-arg "SERVICE_DOMAIN=$service_domain" --label "io.issue-dispatcher.proxy-source=$proxy_fingerprint" \
      --tag "$proxy_image" --file "$tool_dir/proxy.Dockerfile" "$tool_dir"
  fi
}

container_was_running=false

ensure_networks() {
  docker network inspect "$internal_network" >/dev/null 2>&1 || docker network create --internal "$internal_network" >/dev/null
  docker network inspect "$egress_network" >/dev/null 2>&1 || docker network create "$egress_network" >/dev/null
  if ! docker container inspect "$proxy" >/dev/null 2>&1; then
    docker run --detach --restart unless-stopped --name "$proxy" --network "$egress_network" \
      --read-only --tmpfs /tmp:rw,noexec,nosuid,size=32m,uid=13,gid=13 \
      --cap-drop ALL --security-opt no-new-privileges:true "$proxy_image" >/dev/null
  else
    docker start "$proxy" >/dev/null 2>&1 || true
  fi
  docker network connect --alias agent-egress "$internal_network" "$proxy" >/dev/null 2>&1 || true
}

# Both consoles can launch docker exec sessions. Never interrupt another
# console's active work when stopping or replacing the shared runtime.
require_idle() {
  node --input-type=module -e '
    const {registry,alive}=await import(process.argv[1]);
    const provider=process.argv[2];
    if(registry().read().jobs.some(j=>alive(j.pid)&&(j.provider===provider||j.container==="issue-dispatcher-agent-"+provider))){
      console.error(provider+" has scheduled work. Wait for the shared jobs queue to clear.");
      process.exit(1);
    }' "$tool_dir/../../src/resource-registry.mjs" "$agent"
  if [ "$(docker container inspect --format '{{.State.Status}}' "$container" 2>/dev/null || true)" = running ]; then
    # A connected Blender relay waits for the lifetime of the dispatcher.
    # Filter only its exact command line. Never send process arguments to the host.
    processes=$(docker exec "$container" node -e '
      const fs=require("node:fs");
      for (const pid of fs.readdirSync("/proc")) {
        if (!/^\d+$/.test(pid) || +pid===1 || +pid===process.pid) continue;
        try {
          const args=fs.readFileSync("/proc/"+pid+"/cmdline","utf8");
          if (!args && /^State:\s+Z/m.test(fs.readFileSync("/proc/"+pid+"/status","utf8"))) continue;
          if (args!=="/usr/bin/python3\0-I\0/opt/dispatcher/blender-relay.py\0") console.log(pid);
        } catch(e) { if (e.code!=="ENOENT") throw e; }
      }')
    if [ -n "$processes" ]; then
      echo "$agent has active processes. Wait for shared tasks and shells to finish." >&2
      exit 1
    fi
  fi
}

ensure_instance() {
  if [ "$(docker container inspect --format '{{.State.Status}}' "$container" 2>/dev/null || true)" = running ]; then container_was_running=true; fi
  auth_mount=
  auth_volume=
  if [ "$agent" = codex ]; then
    auth_volume=${CODEX_AUTH_VOLUME:-issue-dispatcher-codex-auth}
    if docker volume inspect "$auth_volume" >/dev/null 2>&1; then
      auth_mount="--mount type=volume,source=$auth_volume,target=/home/agent/.codex"
    else
      auth_volume=
    fi
  fi
  if [ "$action" = start ] || ! docker image inspect "$image" >/dev/null 2>&1 || ! docker image inspect "$proxy_image" >/dev/null 2>&1; then build_images; fi
  ensure_networks
  docker volume create "$workspace_volume" >/dev/null
  docker volume create "$home_volume" >/dev/null
  if ! docker volume inspect "$exchange_volume" >/dev/null 2>&1; then
    docker volume create "$exchange_volume" >/dev/null
    docker run --rm --user 0 --entrypoint sh --mount "type=volume,source=$exchange_volume,target=/exchange" "$image" -c 'chown 10001:10001 /exchange'
  fi
  current_image=$(docker image inspect --format '{{.Id}}' "$image")
  old_container_image=$(docker container inspect --format '{{.Image}}' "$container" 2>/dev/null || true)
  old_auth_volume=$(docker container inspect --format '{{range .Mounts}}{{if eq .Destination "/home/agent/.codex"}}{{.Name}}{{end}}{{end}}' "$container" 2>/dev/null || true)
  if [ -n "$old_container_image" ] && { [ "$old_container_image" != "$current_image" ] || [ "$old_auth_volume" != "$auth_volume" ]; }; then
    require_idle
    docker rm --force "$container" >/dev/null
    container_was_running=false
  fi
  old_proxy_image=$(docker container inspect --format '{{.Image}}' "$proxy" 2>/dev/null || true)
  current_proxy_image=$(docker image inspect --format '{{.Id}}' "$proxy_image")
  if [ -n "$old_proxy_image" ] && [ "$old_proxy_image" != "$current_proxy_image" ]; then
    require_idle
    docker rm --force "$proxy" >/dev/null
    docker run --detach --restart unless-stopped --name "$proxy" --network "$egress_network" \
      --read-only --tmpfs /tmp:rw,noexec,nosuid,size=32m,uid=13,gid=13 \
      --cap-drop ALL --security-opt no-new-privileges:true "$proxy_image" >/dev/null
    docker network connect --alias agent-egress "$internal_network" "$proxy" >/dev/null 2>&1 || true
  fi
  if docker container inspect "$container" >/dev/null 2>&1; then
    docker start "$container" >/dev/null 2>&1 || true
  else
    # auth_mount expands to zero or one already-quoted Docker option.
    # shellcheck disable=SC2086
    docker run --detach --restart unless-stopped --name "$container" --network "$internal_network" \
      --read-only --tmpfs /tmp:rw,noexec,nosuid,size=1g \
      --mount "type=volume,source=$workspace_volume,target=/workspace" \
      --mount "type=volume,source=$home_volume,target=/home/agent" $auth_mount \
      --mount "type=volume,source=$exchange_volume,target=/exchange" \
      --cap-drop ALL --security-opt no-new-privileges:true \
      --pids-limit 256 --memory 6g --cpus 4 \
      --env HOME=/home/agent --env CODEX_HOME=/home/agent/.codex \
      --env "HTTPS_PROXY=$proxy_url" --env "HTTP_PROXY=$proxy_url" --env "ALL_PROXY=$proxy_url" \
      --env "https_proxy=$proxy_url" --env "http_proxy=$proxy_url" --env "all_proxy=$proxy_url" \
      --env NO_PROXY=localhost,127.0.0.1 --env no_proxy=localhost,127.0.0.1 \
      "$image" >/dev/null
  fi
}

if [ "$action" = status ]; then
  state_or_missing() { docker container inspect --format '{{.State.Status}}' "$1" 2>/dev/null || printf missing; }
  docker info --format '{{.ServerVersion}}' >/dev/null 2>&1 || { echo 'unknown|unknown'; exit 0; }
  outdated=false
  actual=$(docker container inspect --format '{{.Image}}' "$container" 2>/dev/null || true)
  if [ -n "$actual" ]; then
    expected=$(docker image inspect --format '{{.Id}}' "$image" 2>/dev/null || true)
    built=$(docker image inspect --format '{{index .Config.Labels "io.issue-dispatcher.agent-source"}}' "$actual" 2>/dev/null || true)
    source=$(source_fingerprint "$tool_dir/Dockerfile" "$tool_dir/container" "$tool_dir/agents")
    if [ "$actual" != "$expected" ] || [ "$built" != "$source" ]; then outdated=true; fi
  fi
  printf '%s|%s|%s\n' "$(state_or_missing "$container")" "$(state_or_missing "$proxy")" "$outdated"
  exit 0
fi
if [ "$action" = has-work ]; then
  repo_key=$(repo_key_for "${3:?Repository required}")
  issue=${4:?Issue required}
  case "$issue" in *[!0-9]*) exit 2 ;; esac
  base="/home/agent/.issue-dispatcher/$repo_key/issue-$issue-work"
  docker exec "$container" sh -c 'test -s "$1.session" || test -f "$1.active"' sh "$base"
  exit 0
fi
if [ "$action" = start ]; then
  ensure_instance
  if [ "$container_was_running" != true ]; then
    docker exec --env AGENT_NAME="$agent" --env REPO_URL=https://github.com/dispatcher/runtime.git \
      "$container" /usr/local/bin/agent-entrypoint recover dispatcher 0 >/dev/null 2>&1 || true
  fi
  echo "Started reusable $agent agent container $container."; exit 0
fi
if [ "$action" = stop ]; then
  require_idle
  docker stop --time 2 "$container" "$proxy" >/dev/null 2>&1 || true
  echo "Stopped $agent agent container; issue sessions remain in Docker volumes."; exit 0
fi

if [ "$action" = cancel ]; then
  repo=${3:?GitHub repository name is required}
  issue=${4:?Issue number is required}
  repo_key=$(repo_key_for "$repo")
  docker exec --env AGENT_NAME="$agent" --env REPO_URL="https://github.com/$repo.git" \
    "$container" /usr/local/bin/agent-entrypoint cancel "$repo_key" "$issue"
  exit 0
fi

if [ "$action" = list ] || [ "$action" = cleanup ]; then
  repo=${3:?GitHub repository name is required}
  repo_key=$(repo_key_for "$repo")
  if [ "$(docker container inspect --format '{{.State.Status}}' "$container" 2>/dev/null || true)" != running ]; then
    echo "$agent container is not running; refusing to start it for $action." >&2
    exit 3
  fi
  if [ "$action" = list ]; then
    docker exec --env AGENT_NAME="$agent" --env REPO_URL="https://github.com/$repo.git" \
      "$container" /usr/local/bin/agent-entrypoint list "$repo_key"
  else
    issue=${4:?Issue number is required}
    docker exec --env AGENT_NAME="$agent" --env REPO_URL="https://github.com/$repo.git" \
      "$container" /usr/local/bin/agent-entrypoint cleanup "$repo_key" "$issue"
  fi
  exit $?
fi

ensure_instance
case "$action" in
  work|pr-work|discuss|review)
    repo=${3:?GitHub repository name is required}
    issue=${4:?Issue number is required}
    prompt=${5:?Agent prompt is required}
    pr=${6:-}
    token=${GH_TOKEN:?Set GH_TOKEN to a fine-grained token with access to the target repository}
    case "$repo" in */*) ;; *) echo "Repository must be OWNER/REPO" >&2; exit 2 ;; esac
    case "$repo" in *[!A-Za-z0-9_./-]*|'') echo "Invalid repository name" >&2; exit 2 ;; esac
    if [ "$agent" = codex ] && ! docker exec "$container" codex login status >/dev/null 2>&1; then
      echo "Codex is not signed in. Complete the Codex setup action first." >&2; exit 2
    fi
    if [ "$agent" = claude ] && ! docker exec "$container" claude auth status >/dev/null 2>&1; then
      echo "Claude Code is not signed in. Complete the Claude setup action first." >&2; exit 2
    fi
    repo_key=$(repo_key_for "$repo")
    if [ "$action" = pr-work ]; then repo_key="$repo_key-pr"; fi
    if [ "$action" = work ] || [ "$action" = pr-work ]; then
      exec node "$tool_dir/../../src/implementation.mjs" "$container" "$image" "$repo_key" "$@"
    fi
    if [ "$action" = discuss ]; then tty_args=-it; else tty_args=-i; fi
    if [ "$action" = review ]; then
      set -- "$action" "$repo_key" "$issue" "$prompt" "$pr"
    else
      set -- "$action" "$repo_key" "$issue" "$prompt"
    fi
    # Arguments are passed individually; prompts are never evaluated by a shell.
    # shellcheck disable=SC2086
    exec node "$tool_dir/../../src/scheduled-agent.mjs" "$agent" "$repo" "$issue" exec $tty_args --env GH_TOKEN \
      --env AGENT_NAME="$agent" --env REPO_URL="https://github.com/$repo.git" \
      "$container" /usr/local/bin/agent-entrypoint "$@"
    ;;
  cleanup)
    repo=${3:?GitHub repository name is required}
    issue=${4:?Issue number is required}
    repo_key=$(repo_key_for "$repo")
    docker exec --env AGENT_NAME="$agent" --env REPO_URL="https://github.com/$repo.git" \
      "$container" /usr/local/bin/agent-entrypoint cleanup "$repo_key" "$issue"
    ;;
  list)
    repo=${3:?GitHub repository name is required}
    repo_key=$(repo_key_for "$repo")
    docker exec --env AGENT_NAME="$agent" --env REPO_URL="https://github.com/$repo.git" \
      "$container" /usr/local/bin/agent-entrypoint list "$repo_key"
    ;;
  *) echo "Unknown action: $action" >&2; exit 2 ;;
esac
