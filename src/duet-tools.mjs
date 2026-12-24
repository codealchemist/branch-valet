// The programs that Claude Code runs for the BranchValet Duet session: the only
// two tools it has, both read-only, and the hooks that guard it.
//   node duet-tools.mjs serve <bridge folder>
//   node duet-tools.mjs hook <event> <session folder>
import {appendFileSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {bridgeFiles} from './bridge.mjs';
import {allWaiting,howTo,live,statusLine} from './bridge-state.mjs';

const text=value=>({type:'text',text:value});
const TOOLS={
  get_status:{description:'The current state of BranchValet: first the line to repeat, then the details as JSON.',properties:{},
    run(files){
      const status=files.readStatus(),now=Date.now();
      const waiting=allWaiting(status.consoles,now).map(item=>({...item,howToResolve:howTo(item)}));
      return [text(statusLine(status,now)),text(JSON.stringify({consoles:status.consoles.map(({waitingOnYou,...part})=>({...part,open:live(part,now)})),waitingOnYou:waiting}))];
    }},
  get_events:{description:'What happened in BranchValet, oldest first, as one JSON record per line. Times are in UTC.',properties:{limit:{type:'integer',minimum:1,maximum:500,description:'How many of the latest records. 100 by default.'}},
    run:(files,{limit})=>[text(files.readEvents(Number.isInteger(limit)?Math.min(500,Math.max(1,limit)):100).map(item=>JSON.stringify(item)).join('\n')||'Nothing recorded yet.')]}
};
export const allowed=Object.keys(TOOLS).map(name=>'mcp__branchvalet__'+name);

// A local MCP server over standard input and output. It opens no network port.
export function answer({id,method,params},files){
  if(id===undefined)return null;
  const reply=result=>({jsonrpc:'2.0',id,result}),error=(code,message)=>({jsonrpc:'2.0',id,error:{code,message}});
  if(method==='initialize')return reply({protocolVersion:params?.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'branchvalet',version:'1.0.0'}});
  if(method==='ping')return reply({});
  if(method==='tools/list')return reply({tools:Object.entries(TOOLS).map(([name,{description,properties}])=>({name,description,inputSchema:{type:'object',properties,additionalProperties:false},annotations:{readOnlyHint:true}}))});
  if(method!=='tools/call')return error(-32601,'Not available');
  if(!Object.hasOwn(TOOLS,params?.name))return error(-32602,'Unknown tool');
  try{return reply({content:TOOLS[params.name].run(files,params.arguments||{})});}
  catch{return reply({content:[text('The BranchValet status could not be read. Look at the consoles.')],isError:true});}
}

// record keeps what the check needs: the tools asked for and the answers.
export function hook(event,folder,input,env=process.env){
  const record=entry=>appendFileSync(join(folder,'activity.jsonl'),JSON.stringify({at:Date.now(),event,...entry})+'\n',{mode:0o600});
  if(event==='start')writeFileSync(join(folder,'inbox.json'),JSON.stringify({path:env.CLAUDE_CODE_MESSAGING_SOCKET,token:env.CLAUDE_CODE_MESSAGING_TOKEN,transcript:input.transcript_path}),{mode:0o600});
  else if(event==='prompt')record({text:String(input.prompt||'').slice(0,4000)});
  else if(event==='stop')record({text:String(input.last_assistant_message||'').slice(0,8000)});
  else{
    // Anything that is not on the list is blocked, also tools of later versions.
    const ok=event==='tool'&&allowed.includes(input.tool_name);
    record({tool:String(input.tool_name),ok});
    if(!ok)return 'Blocked: this session can only read the BranchValet status.';
  }
  return '';
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  const [mode,...args]=process.argv.slice(2);
  if(mode==='serve'){
    const files=bridgeFiles(args[0]);
    createInterface({input:process.stdin}).on('line',line=>{
      let request;
      try{request=JSON.parse(line);}catch{return;}
      const result=answer(request,files);
      if(result)process.stdout.write(JSON.stringify(result)+'\n');
    });
  }else if(mode==='hook'){
    // Exit code 2 blocks a tool call.
    const [event,folder]=args;
    let refused='Blocked: the guard of this session failed.';
    try{refused=hook(event,folder,JSON.parse(readFileSync(0,'utf8')));}catch{if(event!=='tool')refused='';}
    if(refused){process.stderr.write(refused);process.exitCode=2;}
  }else process.exitCode=1;
}
