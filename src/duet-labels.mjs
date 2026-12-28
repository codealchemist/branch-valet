#!/usr/bin/env node
// branch-valet duet-labels                 lists the repositories with labels on
// branch-valet duet-labels on owner/name   shows the state of the work as GitHub labels
// branch-valet duet-labels off owner/name  stops, and removes the labels it added
import {bridgeFiles} from './bridge.mjs';
import {clearLabels} from './github-labels.mjs';

const files=bridgeFiles(),[command,repo]=process.argv.slice(2),list=files.readSettings().githubLabels;
try{
  if(!command)console.log(list.length?'GitHub labels are on for '+list.join(', '):'GitHub labels are off. Turn them on with: branch-valet duet-labels on owner/name');
  else if(!['on','off'].includes(command)||!/^[\w.-]+\/[\w.-]+$/.test(repo||''))throw Error('Usage: branch-valet duet-labels on|off owner/name');
  else{
    files.saveSettings({githubLabels:[...new Set([...list.filter(name=>name!==repo),...(command==='on'?[repo]:[])])]});
    if(command==='off')await clearLabels(repo,files.root);
    console.log(command==='on'?'On for '+repo+'. Open consoles start within a minute. Anyone who can read the repository sees these labels.':'Off for '+repo+'. The labels were removed from its issues and pull requests.');
  }
}catch(error){console.error(error.message);process.exitCode=1;}
