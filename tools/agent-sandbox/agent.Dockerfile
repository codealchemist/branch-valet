# The layer of one agent over the shared base: its tool, with an exact version, and its
# adapter. agent-runtime.sh builds it.
ARG BASE
FROM ${BASE}
ARG AGENT
ARG PROGRAMS
USER root
COPY agents/adapters/${AGENT}/package.json agents/adapters/${AGENT}/package-lock.json /opt/agent-clis/
RUN npm ci --prefix /opt/agent-clis --no-audit --no-fund \
    && for name in ${PROGRAMS}; do \
         if [ -e "/opt/agent-clis/node_modules/.bin/$name" ]; then ln -s "/opt/agent-clis/node_modules/.bin/$name" /usr/local/bin/ || exit 1; fi; \
       done \
    && chmod -R a+rX /opt/agent-clis
COPY agents/adapters/${AGENT}/ /opt/agent-guides/adapters/${AGENT}/
# COPY keeps the host's modes, and the agent runs as another user than the owner.
# Settings that the agent cannot change belong to root, in the folder of the tool in /etc.
# A program of the adapter itself, such as a wrapper, replaces the one from npm.
RUN chmod -R a+rX /opt/agent-guides \
    && if [ -d "/opt/agent-guides/adapters/${AGENT}/etc" ]; then cp -R "/opt/agent-guides/adapters/${AGENT}/etc" "/etc/${AGENT}"; fi \
    && if [ -d "/opt/agent-guides/adapters/${AGENT}/bin" ]; then \
         for file in /opt/agent-guides/adapters/${AGENT}/bin/*; do \
           [ -f "$file" ] || continue; \
           install -m 0555 "$file" "/usr/local/bin/$(basename "$file")"; \
         done; \
       fi
USER agent
