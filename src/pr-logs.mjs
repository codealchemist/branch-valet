#!/usr/bin/env node
// Prints the saved events of a PR. It works for merged and closed PRs too.
import {execFileSync} from 'node:child_process';
import {requireMigrated} from './migrate.mjs';
import {prLog} from './pr-log.mjs';
import {clean} from './pr-model.mjs';

const [folder,number]=process.argv.slice(2);
if(!folder||!/^[1-9]\d*$/.test(number||'')){
  console.error('Usage: npm run logs -- <project-folder> <PR number>');
  process.exit(2);
}
requireMigrated();
try{
  const repo=execFileSync('gh',['repo','view','--json','nameWithOwner','--jq','.nameWithOwner'],{cwd:folder,encoding:'utf8',timeout:15000,stdio:['ignore','pipe','pipe']}).trim();
  console.log(clean(prLog(repo).read(Number(number)).join('\n\n'))||'No recorded events for PR #'+number+' of '+repo+'.');
}catch(error){console.error(clean(error.stderr||error.message).trim());process.exitCode=1;}
