# Dependabot updates the digest and clis/package.json. See docs/updates.md.
FROM node:26-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214

ARG DEBIAN_FRONTEND=noninteractive
# The versions come from this image only, never from an update inside a container.
ENV DISABLE_AUTOUPDATER=1
COPY clis/package.json clis/package-lock.json /opt/agent-clis/
RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates curl gh procps python3 python3-pil \
    && npm ci --prefix /opt/agent-clis --no-audit --no-fund \
    && ln -s /opt/agent-clis/node_modules/.bin/claude /opt/agent-clis/node_modules/.bin/codex /usr/local/bin/ \
    && chmod -R a+rX /opt/agent-clis \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

# The scripts of BMAD 7 run with uv, which looks for its packages here and never on the internet.
COPY --chmod=0444 python/wheels.txt /opt/python-wheels/wheels.txt
RUN mkdir /opt/uv && cd /opt/python-wheels \
    && grep -E "^(any|$(uname -m)) " wheels.txt > /opt/uv/list \
    && while read -r arch sum url; do \
        case "$url" in */uv-*) dir=/opt/uv;; *) dir=/opt/python-wheels;; esac; \
        curl -fsSL --proto '=https' -o "$dir/${url##*/}" "$url" && echo "$sum  $dir/${url##*/}" | sha256sum -c - || exit 1; \
    done < /opt/uv/list \
    && python3 -m zipfile -e /opt/uv/uv-*.whl /opt/uv/files \
    && install -m 0555 /opt/uv/files/uv-*.data/scripts/uv /usr/local/bin/uv \
    && rm -r /opt/uv \
    && chmod -R a+rX /opt/python-wheels
ENV UV_OFFLINE=1 UV_NO_INDEX=1 UV_FIND_LINKS=/opt/python-wheels UV_PYTHON_DOWNLOADS=never

COPY --chmod=0555 container/image-preview /usr/local/bin/image-preview
COPY --chmod=0555 container/image-optimize /usr/local/bin/image-optimize
COPY container/browser-tool /usr/local/bin/browser-tool
COPY container/browser-mcp /usr/local/bin/browser-mcp
COPY container/agent-usage /usr/local/bin/agent-usage
COPY container/blender-job /usr/local/bin/blender-job
COPY container/blender-relay.py container/glb.py /opt/dispatcher/
COPY container/agent-entrypoint.sh /usr/local/bin/agent-entrypoint
COPY agents/ /opt/agent-guides/
# COPY keeps the host's modes, and the agent runs as another user than the owner.
RUN chmod 0555 /usr/local/bin/agent-entrypoint /usr/local/bin/browser-tool \
        /usr/local/bin/browser-mcp /usr/local/bin/blender-job \
        /usr/local/bin/agent-usage \
    && chmod -R a+rX /opt/agent-guides /opt/dispatcher \
    && useradd --create-home --uid 10001 --shell /bin/bash agent \
    && mkdir -p /workspace /exchange \
    && chown -R agent:agent /workspace /exchange

USER agent
WORKDIR /workspace
ENTRYPOINT ["sleep", "infinity"]
