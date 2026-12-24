FROM node:26-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends chromium chromium-sandbox && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/browser
RUN npm install --omit=dev playwright-core@1.57.0
COPY container/browser-driver.mjs .
RUN chmod 0644 browser-driver.mjs
USER node
ENTRYPOINT ["node","browser-driver.mjs"]
