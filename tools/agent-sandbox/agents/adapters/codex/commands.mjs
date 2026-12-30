// What BranchValet knows about Codex. Checked with 0.180.0. See docs/adding-an-agent.md.

export function codexTurn(text){
  let id,message='';
  for(const line of String(text).split('\n')){
    let event;
    try{event=JSON.parse(line);}catch{continue;}
    if(event?.type==='thread.started')id=event.thread_id;
    if(event?.item?.type==='agent_message')message=event.item.text;
  }
  return {id,message};
}
export default {
  cleanAuth:`const login=read('/to/auth.json');
for(const name of fs.readdirSync('/to'))fs.rmSync('/to/'+name,{recursive:true,force:true});
if(login)write('/to/auth.json',login);`,
  draft:({id,resume,modelFlags})=>['bash','-c','set -o pipefail; $(command -v agent-usage) codex exec "$@" | grep -E \'"type":"(thread.started|agent_message|error|turn.failed)"\'','codex',
    ...modelFlags,'--sandbox','read-only','-c','approval_policy="never"',...(resume?['resume','--json',id]:['--json']),'-'],
  parseDraftTurn:codexTurn,
  forget:'codex delete "$1" --force',
  draftEdit:(prompt,dir)=>['codex','--sandbox','workspace-write','--ask-for-approval','never','-c','sandbox_workspace_write.writable_roots='+JSON.stringify([dir]),prompt],
  edit:(message,dir)=>['codex','--sandbox','workspace-write','--ask-for-approval','never','-c',
          'sandbox_workspace_write.writable_roots='+JSON.stringify([dir+'/.git']),
          '-c','sandbox_workspace_write.network_access=true',message],
  model:({model,effort})=>['-c','model="'+model+'"','-c','model_reasoning_effort="'+effort+'"'],
  discussion:prompt=>['codex','--sandbox','read-only','--ask-for-approval','never',prompt],
  report(live){
    const cmd=['codex','exec','--ephemeral','--skip-git-repo-check','--sandbox','read-only','-'];
    if(live)cmd.splice(1,0,'-c','mcp_servers.live.command="/usr/local/bin/browser-mcp"','-c','mcp_servers.live.env_vars=["DISPATCH_LEASE"]',
      // codex exec cannot ask, and cancels every call to a tool that waits for approval.
      '-c','mcp_servers.live.default_tools_approval_mode="approve"','-c','mcp_servers.live.tool_timeout_sec=330');
    return cmd;
  },
  // It prints one event per line, also for its own errors.
  finalMessage(raw){
    let text='';
    for(const line of raw.split('\n'))try{
      const {type,item}=JSON.parse(line);
      if(type==='item.completed'&&item?.type==='agent_message')text=String(item.text||'');
    }catch{}
    return text;
  },
  errorMessage:output=>output.split('\n').flatMap(line=>{
    try{const event=JSON.parse(line);return ['error','turn.failed'].includes(event?.type)?[event.message||event.error?.message||'']:[];}catch{return [];}
  }).filter(Boolean).at(-1)||'',
  // A turn that only reads prints its error as "ERROR: …" at the end, not as an event.
  readOnlyError:stderr=>stderr.trim().split('\n').slice(-3).filter(line=>/^ERROR: /.test(line)).map(line=>line.slice(7)).at(-1)||'',
  // It names no zone. It uses the one of its container, which is UTC.
  limits:[
    [/^You['’]ve hit your usage limit\b(?:.*?\btry again at (.+?)\.?$)?/i,match=>({window:'usage',reset:match[1]})],
    [/^Your workspace is out of credits|^You hit your spend cap|^Quota exceeded|has reached its spend limit/i,()=>({})]
  ],
  modelName(model){
    const [,version,kind]=/^gpt-([\d.]+)(?:-([a-z]+))?$/.exec(model)||[];
    return version&&'GPT-'+version+(kind?' '+kind[0].toUpperCase()+kind.slice(1):'');
  },
  // Asks for the usage windows without calling a model.
  usage:{
    command:['codex','app-server'],
    ask:[{id:0,method:'initialize',params:{clientInfo:{name:'branch_valet',title:'BranchValet',version:'1'}}},{method:'initialized'},
      {id:1,method:'account/rateLimits/read',params:{excludeResetCreditDetails:true}}],
    read(event){
      if(event.id!==1)return;
      const {planType:plan,primary,secondary}=event.result?.rateLimits||{};
      return {plan,windows:[primary,secondary].map(item=>item&&{minutes:item.windowDurationMins,usedPercent:item.usedPercent,resetsAt:item.resetsAt*1000})};
    }
  },
  // Asks for the models of the account without calling one.
  listModels:{
    command:['codex','app-server'],
    ask:[{id:0,method:'initialize',params:{clientInfo:{name:'branch_valet',title:'BranchValet',version:'1'}}},{method:'initialized'},
      {id:1,method:'model/list',params:{limit:100}}],
    read:event=>event.id===1?event.result?.data.filter(item=>!item.hidden)
      .map(item=>({id:item.model,name:item.displayName,efforts:item.supportedReasoningEfforts?.map(({reasoningEffort})=>reasoningEffort),usual:item.isDefault})):undefined
  },
  // It reports tokens without a price. Its rate card is in the settings.
  weigh(models,{codexCredits}){
    let total=0;
    for(const [model,use] of Object.entries(models)){
      const [input,cached,output]=codexCredits[model]||codexCredits.default;
      total+=((use.input+use.cacheWrite)*input+use.cacheRead*cached+use.output*output)/1e6;
    }
    return total;
  },
  // A background server and its updater, which outlive their session and do no work on
  // their own. This function and the next two run inside the container.
  background:function(file,...rest){
    return /^\/home\/agent\/\.codex\/packages\/app-server-daemon\/releases\/[^/]+\/bin\/codex$/.test(file)&&rest[0]==='app-server'&&
      (rest.includes('--managed-daemon')||(rest[1]==='daemon'&&rest[2]==='pid-update-loop'));
  },
  activity:{
    files:function({fs,path,home,dir,walk,add,files}){
      const start=file=>{const fd=fs.openSync(file,'r');try{const data=Buffer.alloc(8192);return data.toString('utf8',0,fs.readSync(fd,data,0,data.length,0));}finally{fs.closeSync(fd);}};
      walk(path.join(home,'.codex/sessions'),file=>{try{if(JSON.parse(/"cwd":("(?:[^"\\]|\\.)*")/.exec(start(file))[1])===dir)add(file);}catch{}});
      return [...files].sort((a,b)=>b.time-a.time)[0];
    },
    step:function(item,{last,run,done,answered,restart}){
      const part=item.payload||{};
      if(item.type==='event_msg'&&part.type==='task_started')restart();
      else if(item.type==='event_msg'&&part.type==='task_complete')answered();
      else if(item.type==='response_item'&&/_call$/.test(part.type)&&part.call_id){
        let command='';
        // It can wait for a command that it started in an earlier step.
        if(part.name==='write_stdin')command=last();
        else try{const given=part.action||JSON.parse(part.arguments),value=given.cmd??given.command;command=Array.isArray(value)?value.join(' '):value||'';}catch{if(part.name==='exec')command=part.input;}
        run(part.call_id,command);
      }else if(item.type==='response_item'&&/_call_output$/.test(part.type))done(part.call_id);
    }
  }
};
