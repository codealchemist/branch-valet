FROM node:22-bookworm-slim

ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates curl gh procps python3 python3-pil \
    && npm install --global @anthropic-ai/claude-code @openai/codex \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

COPY --chmod=0555 container/image-preview /usr/local/bin/image-preview
COPY container/browser-tool /usr/local/bin/browser-tool
COPY container/browser-mcp /usr/local/bin/browser-mcp
COPY container/blender-job /usr/local/bin/blender-job
COPY container/blender-relay.py container/glb.py /opt/dispatcher/
RUN chmod 0555 /usr/local/bin/blender-job
COPY container/agent-entrypoint.sh /usr/local/bin/agent-entrypoint
COPY agents/ /opt/agent-guides/
RUN chmod 0555 /usr/local/bin/agent-entrypoint \
    && useradd --create-home --uid 10001 --shell /bin/bash agent \
    && mkdir -p /workspace /exchange \
    && chown -R agent:agent /workspace /exchange

USER agent
WORKDIR /workspace
ENTRYPOINT ["sleep", "infinity"]
