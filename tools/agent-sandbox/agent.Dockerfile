# The layer of one agent over the shared base: its tool, with an exact version, and its
# adapter. agent-runtime.sh builds it.
ARG BASE
FROM ${BASE}
ARG AGENT
ARG PROGRAMS
USER root
COPY agents/adapters/${AGENT}/package.json agents/adapters/${AGENT}/package-lock.json /opt/agent-clis/
RUN npm ci --prefix /opt/agent-clis --no-audit --no-fund \
    && for name in ${PROGRAMS}; do ln -s "/opt/agent-clis/node_modules/.bin/$name" /usr/local/bin/ || exit 1; done \
    && chmod -R a+rX /opt/agent-clis
COPY agents/adapters/${AGENT}/ /opt/agent-guides/adapters/${AGENT}/
# COPY keeps the host's modes, and the agent runs as another user than the owner.
RUN chmod -R a+rX /opt/agent-guides
USER agent
