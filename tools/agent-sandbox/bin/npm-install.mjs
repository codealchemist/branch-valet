// The builder receives only these two base manifests via stdin.
export const install=`
const fs=require('node:fs');
const [manifest,lockfile]=JSON.parse(fs.readFileSync(0,'utf8'));
const lock=JSON.parse(lockfile);
if(![2,3].includes(lock.lockfileVersion)||!lock.packages||JSON.parse(manifest).workspaces)
  throw Error('Expected a standalone npm project with a v2 or v3 lockfile');
for(const [name,entry] of Object.entries(lock.packages)){
  if(!name)continue;
  if(entry.link||!entry.integrity||!entry.resolved?.startsWith('https://registry.npmjs.org/'))
    throw Error('Only integrity-pinned public npm registry dependencies are supported');
}
fs.writeFileSync('package.json',manifest);
fs.writeFileSync('package-lock.json',lockfile);
`;
// A busy computer needs longer than the minute this usually takes.
export const INSTALL_SECONDS=360;
export const npmCi='npm ci --include=dev --ignore-scripts --no-audit --no-fund';
