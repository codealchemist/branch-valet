// Runs inside an agent container and prints what one turn does now, as JSON:
// transcript  the size and time of its session files, which grow while it works
// cpu         seconds used by its processes
// others      programs it runs, without the agent itself
// commit      when the last commit was made
// step        with "cause": command, finished or answered, and the open command
// The format of the session files is internal to Claude Code and Codex. It was
// checked with 2.1.358 and 0.180.0. If it changes, only step and command go missing.
import {background} from './runtime-idle.mjs';

function inspect(lease,agent,dir,cause){
  const fs=require('node:fs'),path=require('node:path'),home=process.env.HOME||'/home/agent',result={others:[]};
  const text=file=>fs.readFileSync(file,'utf8'),list=folder=>{try{return fs.readdirSync(folder,{withFileTypes:true});}catch{return [];}};
  // The processes that carry the identifier of this turn.
  const own=/^(claude|codex)/;
  for(const {name:id} of list('/proc')){
    if(!/^\d+$/.test(id)||+id===process.pid)continue;
    try{
      if(!text('/proc/'+id+'/environ').split('\0').includes('DISPATCH_LEASE='+lease))continue;
      const args=text('/proc/'+id+'/cmdline').replace(/\0$/,'').split('\0'),stat=text('/proc/'+id+'/stat');
      const fields=stat.slice(stat.lastIndexOf(')')+2).split(' ');
      if(fields[0]==='Z'||background(args))continue;
      // Its own time and that of the programs it waited for, in hundredths.
      result.cpu=(result.cpu||0)+fields.slice(11,15).reduce((sum,value)=>sum+Number(value),0)/100;
      const names=args.slice(0,2).map(arg=>path.basename(arg));
      if(own.test(names[0])||/^node/.test(names[0])&&own.test(names[1])||args.some(arg=>/\/(agent-entrypoint|agent-usage|browser-tool|browser-mcp)$/.test(arg)))continue;
      if(result.others.length<3)result.others.push(names[0].slice(0,40));
    }catch{}
  }
  // The session files of this turn. Claude keeps those of its helpers in a folder.
  const files=[],add=file=>{try{const {size,mtimeMs}=fs.statSync(file);files.push({file,size,time:mtimeMs});}catch{}};
  const walk=(folder,take)=>{for(const item of list(folder)){const file=path.join(folder,item.name);if(item.isDirectory())walk(file,take);else if(item.name.endsWith('.jsonl'))take(file);}};
  let main;
  if(agent==='claude'){
    try{
      const session=text(path.join(home,'.branch-valet',path.basename(path.dirname(dir)),path.basename(dir)+'.session')).trim(),root=path.join(home,'.claude/projects');
      if(/^[\w-]+$/.test(session))for(const project of list(root)){
        const file=path.join(root,project.name,session);
        add(file+'.jsonl');walk(file,add);
      }
      main=files.find(item=>path.basename(item.file)===session+'.jsonl');
    }catch{}
  }else{
    const start=file=>{const fd=fs.openSync(file,'r');try{const data=Buffer.alloc(8192);return data.toString('utf8',0,fs.readSync(fd,data,0,data.length,0));}finally{fs.closeSync(fd);}};
    walk(path.join(home,'.codex/sessions'),file=>{try{if(JSON.parse(/"cwd":("(?:[^"\\]|\\.)*")/.exec(start(file))[1])===dir)add(file);}catch{}});
    main=[...files].sort((a,b)=>b.time-a.time)[0];
  }
  if(files.length)result.transcript=files.reduce((sum,item)=>sum+item.size,0)+':'+Math.max(...files.map(item=>item.time));
  try{result.commit=Number(require('node:child_process').execFileSync('git',['-C',dir,'log','-1','--format=%ct'],{encoding:'utf8',timeout:3000,stdio:['ignore','pipe','ignore']}))*1000||undefined;}catch{}
  if(!cause||!main)return result;
  // Only the end of the file, which can be large.
  try{
    const fd=fs.openSync(main.file,'r'),from=Math.max(0,main.size-(1<<20)),data=Buffer.alloc(main.size-from);
    try{fs.readSync(fd,data,0,data.length,from);}finally{fs.closeSync(fd);}
    const lines=data.toString('utf8').split('\n').slice(from?1:0),open=new Map();
    let step,ran='';
    const run=(id,command)=>{open.set(id,command);if(command)ran=command;step='open';};
    const done=id=>{open.delete(id);step='finished';};
    for(const line of lines){
      let item;
      try{item=JSON.parse(line);}catch{continue;}
      if(agent==='claude'){
        const {content,stop_reason:stop}=item.message||{},parts=Array.isArray(content)?content:[];
        if(item.type==='assistant'){
          for(const part of parts)if(part.type==='tool_use')run(part.id,part.name==='Bash'?part.input?.command:'');
          if(stop==='end_turn'&&!open.size)step='answered';
        }else if(item.type==='user'){
          const results=parts.filter(part=>part.type==='tool_result');
          for(const part of results)done(part.tool_use_id);
          // A new message starts over. Nothing of an earlier turn is still open.
          if(!results.length&&!item.isMeta){open.clear();step='finished';}
        }
      }else{
        const part=item.payload||{};
        if(item.type==='event_msg'&&part.type==='task_started'){open.clear();step='finished';}
        else if(item.type==='event_msg'&&part.type==='task_complete')step='answered';
        else if(item.type==='response_item'&&/_call$/.test(part.type)&&part.call_id){
          let command='';
          // Codex can wait for a command that it started in an earlier step.
          if(part.name==='write_stdin')command=ran;
          else try{const given=part.action||JSON.parse(part.arguments),value=given.cmd??given.command;command=Array.isArray(value)?value.join(' '):value||'';}catch{if(part.name==='exec')command=part.input;}
          run(part.call_id,command);
        }else if(item.type==='response_item'&&/_call_output$/.test(part.type))done(part.call_id);
      }
    }
    // Other tools of the agent, such as a search, have no process of their own.
    const command=[...open.values()].findLast(Boolean);
    if(open.size){if(command){result.step='command';result.command=String(command).slice(0,1000);}}
    else if(step!=='open')result.step=step;
  }catch{}
  return result;
}
export const probe='const background='+background+';console.log(JSON.stringify(('+inspect+')(...process.argv.slice(1))));';
