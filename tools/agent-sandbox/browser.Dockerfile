FROM node:26-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214
RUN apt-get update && apt-get install -y --no-install-recommends chromium chromium-sandbox && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/browser
COPY browser/package.json browser/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY container/browser-driver.mjs .
RUN chmod 0644 browser-driver.mjs package.json package-lock.json
USER node
ENTRYPOINT ["node","browser-driver.mjs"]
