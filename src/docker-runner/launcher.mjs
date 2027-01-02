// A default is generated only when the project's scripts identify a common server.
function launchCommands(manifest){
  const scripts=manifest?.scripts;
  if(!scripts||typeof scripts!=='object'||Array.isArray(scripts))return {};
  const dev=typeof scripts.dev==='string'?scripts.dev.trim().split(/\s+/):[];
  const executable=dev[0]?.split('/').at(-1),framework=executable==='next'&&dev[1]==='dev'?'next':
    executable==='vite'||executable==='webpack-dev-server'?'host':
      ['astro','nuxt'].includes(executable)&&dev[1]==='dev'?'host':'';
  let development='';
  if(framework==='next')development='exec npm run dev -- --hostname 0.0.0.0 --port 4173';
  else if(framework==='host')development='exec npm run dev -- --host 0.0.0.0 --port 4173';
  let production='';
  if(typeof scripts.start==='string')production=(typeof scripts.build==='string'?'npm run build\n':'')+'export HOST=0.0.0.0 HOSTNAME=0.0.0.0 PORT=4173\nexec npm start';
  else if(typeof scripts.build==='string'&&typeof scripts.preview==='string'&&framework==='host')production='npm run build\nexec npm run preview -- --host 0.0.0.0 --port 4173';
  return {dev:development,prod:production};
}

export function launchModes(manifest){
  const commands=launchCommands(manifest);
  return Object.keys(commands).filter(mode=>commands[mode]);
}

export function defaultLauncher(manifest){
  const commands=launchCommands(manifest);
  if(!Object.values(commands).some(Boolean))return null;
  return `#!/bin/sh
set -eu
case "\${1:-dev}" in
  dev) ${commands.dev||`echo 'No inferred dev command; edit docker-run.sh.' >&2; exit 2`} ;;
  prod) ${commands.prod||`echo 'No inferred production command; edit docker-run.sh.' >&2; exit 2`} ;;
  *) echo 'Usage: docker-run.sh [dev|prod]' >&2; exit 2 ;;
esac
`;
}

export const templateLauncher=`#!/bin/sh
set -eu
echo 'Edit docker-run.sh to start your app on 0.0.0.0:4173.' >&2
exit 2
`;
