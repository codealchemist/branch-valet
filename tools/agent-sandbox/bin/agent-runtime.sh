#!/bin/sh
set -eu

tool_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
# The base has everything but the tools of the agents. Each agent adds a layer with its own,
# so a new version of one does not restart the others.
base_image=${AGENT_SANDBOX_IMAGE:-branch-valet-agent-sandbox:local}
action=${1:?Usage: agent-runtime.sh status|build|start|force-start|stop|force-stop|restart|force-restart|work|pr-work|discuss|review|cleanup|list AGENT ...}
agent=${2:?Agent is required}
case "$agent" in *[!a-z0-9-]*|'') exit 2 ;; esac
# What the adapter of this agent says, already checked: hosts, sign-in and filter.
facts=$(node "$tool_dir/../../src/agent-facts.mjs" "$agent") || exit 2
eval "$facts"
image="branch-valet-agent-$agent:local"

container="branch-valet-agent-$agent"
proxy="branch-valet-proxy-$agent"
internal_network="branch-valet-agent-$agent-internal"
egress_network="branch-valet-agent-$agent-egress"
workspace_volume="branch-valet-agent-$agent-workspace"
home_volume="branch-valet-agent-$agent-home"
exchange_volume="branch-valet-agent-$agent-exchange"
proxy_image=${AGENT_SANDBOX_PROXY_IMAGE:-branch-valet-egress-proxy:$agent}
proxy_url=http://agent-egress:3128
repo_key_for() { node -e 'process.stdout.write(require("node:crypto").createHash("sha256").update(process.argv[1]).digest("hex").slice(0,20))' "$1"; }
# The same files give the same mark wherever BranchValet is installed.
source_fingerprint() { node -e 'const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto"),files=[];function walk(p){const st=fs.statSync(p);if(st.isDirectory())for(const n of fs.readdirSync(p))walk(path.join(p,n));else files.push(p)}const root=process.argv[1];for(const p of process.argv.slice(2))walk(path.join(root,p));files.sort();const h=crypto.createHash("sha256");for(const f of files){h.update(path.relative(root,f));h.update(fs.readFileSync(f));}process.stdout.write(h.digest("hex"))' "$@"; }

base_fingerprint() { source_fingerprint "$tool_dir" Dockerfile python container agents/GUIDE.md; }
agent_fingerprint() { printf '%s-%s' "$(base_fingerprint)" "$(source_fingerprint "$tool_dir" agent.Dockerfile "agents/adapters/$agent")"; }
image_mark() { docker image inspect --format '{{index .Config.Labels "io.branch-valet.agent-source"}}' "$1" 2>/dev/null || true; }

build_images() {
  base_mark=$(base_fingerprint)
  if [ "$base_mark" != "$(image_mark "$base_image")" ]; then
    docker build --label "io.branch-valet.agent-source=$base_mark" --tag "$base_image" --file "$tool_dir/Dockerfile" "$tool_dir"
  fi
  agent_mark=$(agent_fingerprint)
  if [ "$agent_mark" != "$(image_mark "$image")" ]; then
    docker build --build-arg "BASE=$base_image" --build-arg "AGENT=$agent" --build-arg "PROGRAMS=$programs" \
      --label "io.branch-valet.agent-source=$agent_mark" --tag "$image" --file "$tool_dir/agent.Dockerfile" "$tool_dir"
  fi
  # Other addresses that you allowed in your personal settings.
  extra_domains=$(node "$tool_dir/../../src/network.mjs")
  proxy_fingerprint=$(source_fingerprint "$tool_dir" proxy.Dockerfile proxy)
  proxy_fingerprint=$(node -e 'process.stdout.write(require("node:crypto").createHash("sha256").update(process.argv.slice(1).join("\n")).digest("hex"))' "$proxy_fingerprint" "$model_domain" "$auth_domain" "$service_domain" "$local_host" "$local_port" $extra_domains)
  proxy_image_fingerprint=$(docker image inspect --format '{{index .Config.Labels "io.branch-valet.proxy-source"}}' "$proxy_image" 2>/dev/null || true)
  if [ "$proxy_fingerprint" != "$proxy_image_fingerprint" ]; then
    docker build --build-arg "MODEL_DOMAIN=$model_domain" --build-arg "AUTH_DOMAIN=$auth_domain" \
      --build-arg "SERVICE_DOMAIN=$service_domain" --build-arg "EXTRA_DOMAINS=${extra_domains:-invalid.invalid}" \
      --build-arg "LOCAL_HOST=$local_host" --build-arg "LOCAL_PORT=$local_port" --label "io.branch-valet.proxy-source=$proxy_fingerprint" \
      --tag "$proxy_image" --file "$tool_dir/proxy.Dockerfile" "$tool_dir"
  fi
}

container_was_running=false
# The container works for one repository at a time. The consoles name theirs here.
repository=${BRANCH_VALET_REPO:-}
confirmed=
if [ "$action" = force-start ]; then action=start; confirmed=confirmed; fi
case "$action" in work|pr-work|discuss|review) repository=${3:-} ;; esac
container_repo() { node "$tool_dir/../../src/container-repo.mjs" "$@"; }

# Some tools run each command in a sandbox of their own, which Docker's default system call
# filter refuses. Their container gets the same filter with the few calls that this needs.
# The label tells a container that was made with another filter, or with none.
seccomp_profile="$tool_dir/$seccomp_file"
seccomp_label=io.branch-valet.seccomp
expected_seccomp() { if [ -n "$seccomp_file" ]; then source_fingerprint "$tool_dir" "$seccomp_file"; fi; }
container_seccomp() { docker container inspect --format "{{with index .Config.Labels \"$seccomp_label\"}}{{.}}{{end}}" "$container" 2>/dev/null || true; }

# A model on this computer is reached through the proxy. Squid uses the IPv6 address that
# Docker writes for host-gateway, and that gateway does not answer, so the proxy gets IPv4.
proxy_host() {
  [ "$local_host" = host.docker.internal ] || return 0
  ipv4=$(docker run --rm --network "$egress_network" --add-host=host.docker.internal:host-gateway \
    --entrypoint getent "$proxy_image" ahostsv4 host.docker.internal | awk '$2=="STREAM"{print $1; exit}')
  [ -n "$ipv4" ] || { echo "Docker cannot reach this computer as host.docker.internal." >&2; exit 1; }
  printf '%s' "--add-host=host.docker.internal:$ipv4"
}

ensure_networks() {
  docker network inspect "$internal_network" >/dev/null 2>&1 || docker network create --internal "$internal_network" >/dev/null
  docker network inspect "$egress_network" >/dev/null 2>&1 || docker network create "$egress_network" >/dev/null
  if ! docker container inspect "$proxy" >/dev/null 2>&1; then
    # shellcheck disable=SC2046
    docker run --detach --restart unless-stopped --name "$proxy" --network "$egress_network" \
      --read-only --tmpfs /tmp:rw,noexec,nosuid,size=32m,uid=13,gid=13 \
      --cap-drop ALL --security-opt no-new-privileges:true $(proxy_host) "$proxy_image" >/dev/null
  else
    docker start "$proxy" >/dev/null 2>&1 || true
  fi
  docker network connect --alias agent-egress "$internal_network" "$proxy" >/dev/null 2>&1 || true
}

# Both consoles can launch docker exec sessions. Never interrupt another
# console's active work when stopping or replacing the shared runtime.
# Exits 3 when only leftover processes remain. force-stop and force-restart ignore those.
require_idle() {
  node "$tool_dir/../../src/runtime-idle.mjs" "$agent" "$@"
}

# Saved sign-ins and sessions of the old project name must be copied first.
require_migrated() {
  if docker volume inspect "issue-dispatcher-agent-$agent-home" >/dev/null 2>&1 && ! docker volume inspect "$home_volume" >/dev/null 2>&1; then
    echo "Old data found. Run branch-valet migrate first." >&2; exit 1
  fi
}

ensure_instance() {
  require_migrated
  # An old Docker has known ways out of a container.
  node "$tool_dir/../../src/docker-version.mjs"
  if [ "$(docker container inspect --format '{{.State.Status}}' "$container" 2>/dev/null || true)" = running ]; then container_was_running=true; fi
  auth_mount=
  auth_volume=
  if [ -n "$auth_target" ]; then
    auth_volume=$account_volume
    if docker volume inspect "$auth_volume" >/dev/null 2>&1; then
      auth_mount="--mount type=volume,source=$auth_volume,target=$auth_target"
    else
      auth_volume=
    fi
  fi
  if [ "$action" = start ] || ! docker image inspect "$image" >/dev/null 2>&1 || ! docker image inspect "$proxy_image" >/dev/null 2>&1; then build_images; fi
  if [ -n "$repository" ]; then
    if [ "$action" = start ]; then
      container_repo prepare "$agent" "$repository" "$image" $confirmed >/dev/null
    else
      other=$(container_repo other "$agent" "$repository")
      if [ -n "$other" ]; then echo "The $agent container belongs to $other. Start it from Containers to get a clean one." >&2; exit 1; fi
    fi
  fi
  ensure_networks
  docker volume create "$workspace_volume" >/dev/null
  if ! docker volume inspect "$home_volume" >/dev/null 2>&1; then
    docker volume create "$home_volume" >/dev/null
    if [ -n "$repository" ]; then container_repo sign-in "$agent" "$repository" "$image"; fi
  fi
  if ! docker volume inspect "$exchange_volume" >/dev/null 2>&1; then
    docker volume create "$exchange_volume" >/dev/null
    docker run --rm --user 0 --entrypoint sh --mount "type=volume,source=$exchange_volume,target=/exchange" "$image" -c 'chown 10001:10001 /exchange'
  fi
  current_image=$(docker image inspect --format '{{.Id}}' "$image")
  old_container_image=$(docker container inspect --format '{{.Image}}' "$container" 2>/dev/null || true)
  old_auth_volume=
  if [ -n "$auth_target" ]; then
    old_auth_volume=$(docker container inspect --format "{{range .Mounts}}{{if eq .Destination \"$auth_target\"}}{{.Name}}{{end}}{{end}}" "$container" 2>/dev/null || true)
  fi
  # Only an explicit start replaces a container for its filter, never the start of a job.
  old_filter=false
  if [ "$action" = start ] && [ "$(container_seccomp)" != "$(expected_seccomp)" ]; then old_filter=true; fi
  if [ -n "$old_container_image" ] && { [ "$old_container_image" != "$current_image" ] || [ "$old_auth_volume" != "$auth_volume" ] || [ "$old_filter" = true ]; }; then
    require_idle
    docker rm --force "$container" >/dev/null
    container_was_running=false
  fi
  old_proxy_image=$(docker container inspect --format '{{.Image}}' "$proxy" 2>/dev/null || true)
  current_proxy_image=$(docker image inspect --format '{{.Id}}' "$proxy_image")
  if [ -n "$old_proxy_image" ] && [ "$old_proxy_image" != "$current_proxy_image" ]; then
    require_idle
    docker rm --force "$proxy" >/dev/null
    # shellcheck disable=SC2046
    docker run --detach --restart unless-stopped --name "$proxy" --network "$egress_network" \
      --read-only --tmpfs /tmp:rw,noexec,nosuid,size=32m,uid=13,gid=13 \
      --cap-drop ALL --security-opt no-new-privileges:true $(proxy_host) "$proxy_image" >/dev/null
    docker network connect --alias agent-egress "$internal_network" "$proxy" >/dev/null 2>&1 || true
  fi
  if docker container inspect "$container" >/dev/null 2>&1; then
    docker start "$container" >/dev/null 2>&1 || true
    # A container of an earlier version allowed fewer processes.
    docker update --pids-limit 512 "$container" >/dev/null 2>&1 || true
  else
    set --
    if [ -n "$seccomp_file" ]; then set -- --security-opt "seccomp=$seccomp_profile" --label "$seccomp_label=$(expected_seccomp)"; fi
    # auth_mount expands to zero or one already-quoted Docker option.
    # shellcheck disable=SC2086
    docker run --detach --restart unless-stopped --name "$container" --network "$internal_network" \
      --read-only --tmpfs /tmp:rw,noexec,nosuid,size=1g \
      --mount "type=volume,source=$workspace_volume,target=/workspace" \
      --mount "type=volume,source=$home_volume,target=/home/agent" $auth_mount \
      --mount "type=volume,source=$exchange_volume,target=/exchange" \
      --cap-drop ALL --security-opt no-new-privileges:true "$@" \
      --pids-limit 512 --memory 6g --cpus 4 \
      --env HOME=/home/agent \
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
    built=$(image_mark "$actual")
    source=$(agent_fingerprint)
    if [ "$actual" != "$expected" ] || [ "$built" != "$source" ] || [ "$(container_seccomp)" != "$(expected_seccomp)" ]; then outdated=true; fi
  fi
  other=
  if [ -n "$repository" ]; then other=$(container_repo other "$agent" "$repository" 2>/dev/null || true); fi
  printf '%s|%s|%s|%s\n' "$(state_or_missing "$container")" "$(state_or_missing "$proxy")" "$outdated" "$other"
  exit 0
fi
if [ "$action" = build ]; then require_migrated; node "$tool_dir/../../src/docker-version.mjs"; build_images; exit 0; fi
if [ "$action" = has-work ]; then
  repo_key=$(repo_key_for "${3:?Repository required}")
  issue=${4:?Issue required}
  case "$issue" in *[!0-9]*) exit 2 ;; esac
  base="/home/agent/.branch-valet/$repo_key/issue-$issue-work"
  docker exec "$container" sh -c 'test -s "$1.session" || test -f "$1.active"' sh "$base"
  exit 0
fi
# Says when the agent last asked to publish its work on an issue. Empty if it did not.
if [ "$action" = submission ]; then
  repo=${3:?Repository required}
  issue=${4:?Issue required}
  case "$issue" in *[!0-9]*) exit 2 ;; esac
  repo_key=$(repo_key_for "$repo")
  docker exec "$container" sh -c 'stat -c "%y %s" "$1" 2>/dev/null || true' sh "/workspace/$repo_key/issue-$issue-work/.git/dispatcher-ready"
  exit 0
fi
if [ "$action" = restart ] || [ "$action" = force-restart ]; then
  force=; if [ "$action" = force-restart ]; then force=force; fi
  require_migrated
  require_idle $force
  # A failed build leaves the running containers alone. Work may start during a build.
  build_images
  require_idle $force
  for name in "$container" "$proxy"; do
    if docker container inspect "$name" >/dev/null 2>&1; then docker stop --time 2 "$name" >/dev/null; fi
  done
  action=start
fi
if [ "$action" = start ]; then
  ensure_instance
  if [ "$container_was_running" != true ]; then
    docker exec --env AGENT_NAME="$agent" --env REPO_URL=https://github.com/dispatcher/runtime.git \
      "$container" /usr/local/bin/agent-entrypoint recover dispatcher 0 >/dev/null 2>&1 || true
  fi
  if [ -n "$repository" ]; then container_repo restore "$agent" "$repository"; fi
  echo "Started reusable $agent agent container $container."; exit 0
fi
if [ "$action" = stop ] || [ "$action" = force-stop ]; then
  if [ "$action" = force-stop ]; then require_idle force; else require_idle; fi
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
    case "$repo" in */*) ;; *) echo "Repository must be OWNER/REPO" >&2; exit 2 ;; esac
    case "$repo" in *[!A-Za-z0-9_./-]*|'') echo "Invalid repository name" >&2; exit 2 ;; esac
    # shellcheck disable=SC2086
    if ! docker exec "$container" $sign_in_check >/dev/null 2>&1; then
      echo "$agent is not signed in. Complete its setup action first." >&2; exit 2
    fi
    repo_key=$(repo_key_for "$repo")
    if [ "$action" = pr-work ]; then repo_key="$repo_key-pr"; fi
    if [ "$action" = work ] || [ "$action" = pr-work ]; then
      exec node "$tool_dir/../../src/implementation.mjs" "$container" "$base_image" "$repo_key" "$@"
    fi
    if [ "$action" = discuss ]; then tty_args=-it; else tty_args=-i; fi
    if [ "$action" = review ]; then
      set -- "$action" "$repo_key" "$issue" "$prompt" "$pr"
    else
      set -- "$action" "$repo_key" "$issue" "$prompt"
    fi
    # Arguments are passed individually; prompts are never evaluated by a shell.
    # shellcheck disable=SC2086
    exec node "$tool_dir/../../src/scheduled-agent.mjs" "$agent" "$repo" "$issue" exec $tty_args \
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
