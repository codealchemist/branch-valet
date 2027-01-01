FROM node:26-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214

ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
    && apt-get install -y --no-install-recommends tar \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

COPY --chown=node:node npm-proxy.mjs /opt/branch-valet/npm-proxy.mjs
USER node
WORKDIR /tmp
ENTRYPOINT ["sleep", "infinity"]
