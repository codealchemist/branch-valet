// Every branch-valet command, see docs/commands.md. A tool stays a program of its own in
// src/, so what it needs is loaded only when it opens.
export const COMMANDS=[
  // project: optional opens without a repository, true needs one, false never uses it.
  {name:'issues',project:true,script:'dispatcher.mjs',about:'Open the Issues console: plan, assign, review and push'},
  {name:'dashboard',project:false,script:'live-dashboard.mjs',about:'Open the dashboard: what is happening now, read-only'},
  {name:'duet',project:false,script:'duet.mjs',usage:'duet [alerts|scheduled|clean]',about:'Open the Claude Duet connector'},
  {name:'duet-labels',project:false,script:'duet-labels.mjs',usage:'duet-labels [on|off owner/name]',about:'Show the state of the work as GitHub labels for Duet'},
  {name:'setup',project:'optional',about:'Check what is installed, choose agents and sign in'},
  {name:'release',project:true,script:'release.mjs',usage:'release [options]',about:'Prepare or finish a release'},
  {name:'release-check',project:true,script:'install-check.mjs',about:'Add the release check to this project on GitHub'},
  {name:'live-test',project:true,script:'live-test-cli.mjs',about:'Run this project in a disposable Docker app container and browser'},
  {name:'plan',project:'optional',script:'plan-guide.mjs',about:'Plan a new project with BMAD, step by step'},
  {name:'stories',project:true,script:'stories.mjs',usage:'stories [number] [--pr N]',about:'Show the BMAD stories, and the GitHub issue of one'},
  {name:'labels',project:true,script:'label-switch.mjs',about:'Move the open issues to the labels of BMAD 7, after you confirm'},
  {name:'logs',project:true,script:'pr-logs.mjs',usage:'logs <PR>',about:'Read the log of a pull request'},
  {name:'routing',project:true,script:'routing-report.mjs',about:'Show how the choice of agent and model worked out'},
  {name:'usage',project:false,script:'usage-report.mjs',usage:'usage [days] [--text]',about:'Show the usage of the agents'},
  {name:'system',project:false,script:'system-report.mjs',about:'Show system failures that paused the work'},
  {name:'export',project:false,script:'export.mjs',usage:'export [owner/name ...]',about:'Rebuild the data file for a project dashboard'},
  {name:'cleanup',project:false,script:'docker-cleanup.mjs',usage:'cleanup [--list]',about:'Remove Docker leftovers of BranchValet'},
  {name:'security-setup',project:false,script:'update-osv.mjs',first:['--setup'],about:'Download the security tools and their database'},
  {name:'security-update',project:false,script:'update-osv.mjs',about:'Download the newest security database'},
  {name:'migrate',project:false,script:'migrate.mjs',about:'Copy the data of Issue Dispatcher, the old name'},
  {name:'update',project:false,about:'Install the newest version of BranchValet'}
];

// Reads what was typed: {command, folder, args} or {help}, {version}, {error}.
// With dev, for npm start and npm run in a checkout, the folder is the first argument of the
// commands that use one, because the current folder is BranchValet itself.
export function parse(argv,{dev=false}={}){
  const args=[...argv];let folder,command='';
  while(args.length&&!command){
    const first=args.shift();
    if(['-h','--help','help'].includes(first))return {help:true};
    if(['-v','--version'].includes(first))return {version:true};
    if(first==='-C'){
      if(!args.length)return {error:'-C needs a folder.'};
      folder=args.shift();
    }else if(first==='--dev')dev=true;
    else if(dev&&!COMMANDS.some(item=>item.name===first)){args.unshift(first);break;}
    else command=first;
  }
  const found=COMMANDS.find(item=>item.name===command);
  if(command&&!found)return {error:command.startsWith('-')?'There is no option '+command+'.':'There is no command "'+command+'".'};
  if(found&&args.length===1&&['-h','--help'].includes(args[0]))return {help:true,command};
  if(dev&&folder===undefined&&(!found||found.project)&&args.length&&!args[0].startsWith('-'))folder=args.shift();
  if(!found&&args.length)return {error:'There is no command "'+args[0]+'".'};
  return {command,folder,args,dev};
}

export function helpText(name){
  const found=COMMANDS.find(item=>item.name===name);
  if(found)return ['Usage: branch-valet '+(found.usage||found.name),'',found.about+'.'].join('\n');
  const rows=COMMANDS.map(item=>[item.usage||item.name,item.about]);
  return ['Usage: branch-valet [-C <folder>] [command]','','Without a command it opens the start menu for the repository of the current folder.','',
    'Commands:',...rows.map(([left,right])=>'  '+left.padEnd(34)+right),'',
    'Options:','  '+'-C <folder>'.padEnd(34)+'Work as if it was started in that folder','  '+'-h, --help'.padEnd(34)+'Show this help','  '+'-v, --version'.padEnd(34)+'Show the version'].join('\n');
}
