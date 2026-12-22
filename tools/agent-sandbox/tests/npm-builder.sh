#!/bin/sh
# In a disposable build container, mount only the two trusted base manifests.
set -eu
cd /tmp
install=$(node -e 'const s=require("fs").readFileSync(process.argv[1],"utf8");process.stdout.write(s.split("const install=\u0060")[1].split("\u0060;")[0])' /stage/bin/npm-install.mjs)
node -p 'JSON.stringify(["package.json","package-lock.json"].map(f=>require("fs").readFileSync("/project/"+f,"utf8")))' | node -e "$install"
npm ci --ignore-scripts --no-audit --no-fund
test -x node_modules/.bin/tsx
node_modules/.bin/tsx --version
tar -czf /dev/null package.json package-lock.json node_modules
