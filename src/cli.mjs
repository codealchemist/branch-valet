#!/usr/bin/env node
// The branch-valet command. An older Node.js must be able to read this file down to the
// message, so what BranchValet needs is loaded after the check.
const NODE=26;
if(Number(process.versions.node.split('.')[0])<NODE){
  console.error('BranchValet needs Node.js '+NODE+' or later, and this is '+process.versions.node+'. Install it from https://nodejs.org, or with nvm: nvm install '+NODE);
  process.exit(1);
}
import('./start.mjs').then(({start})=>start(process.argv.slice(2))).catch(error=>{console.error(error.message);process.exit(1);});
