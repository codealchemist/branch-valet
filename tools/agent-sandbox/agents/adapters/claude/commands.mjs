// What BranchValet knows about Claude Code. Checked with 2.1.358. See docs/adding-an-agent.md.

// "You've hit your 5-hour limit · resets 10:25pm (UTC)"
const limits=[
  [/^You['’]ve hit your (.{0,40}?)\s?limit\b(?:.*?\bresets (.+?) \(([\w/+-]+)\))?/i,match=>({window:match[1],reset:match[2],zone:match[3]})],
  [/^You['’]re out of (?:extra usage|usage credits)\b|^Credit balance is too low/i,()=>({})]
];
export default {
  keepAuth:`const login=read('/from/.claude/.credentials.json'),config=read('/from/.claude.json')||{};
if(login?.claudeAiOauth){
  write('/to/credentials.json',{claudeAiOauth:login.claudeAiOauth,...(login.organizationUuid?{organizationUuid:login.organizationUuid}:{})});
  write('/to/config.json',Object.fromEntries(['oauthAccount','hasCompletedOnboarding','lastOnboardingVersion'].filter(name=>name in config).map(name=>[name,config[name]])));
}`,
  restoreAuth:`const login=read('/from/credentials.json'),config=read('/from/config.json');
if(login){const home='/home/agent/';fs.mkdirSync(home+'.claude',{recursive:true,mode:0o700});write(home+'.claude/.credentials.json',login);if(config)write(home+'.claude.json',config);}`,
  draft:({id,resume,modelFlags,measure})=>measure(['claude',...modelFlags,'-p','--tools','Read,Grep,Glob',resume?'--resume':'--session-id',id]),
  forget:'find /home/agent/.claude/projects -depth -name "$1*" -exec rm -rf {} +',
  edit:(message,dir)=>['claude','--dangerously-skip-permissions','--',message],
  model:({model,effort})=>['--model',model,'--effort',effort],
  discussion:prompt=>['claude','--tools','Read','--',prompt],
  report(live){
    const cmd=['claude','-p','--tools','','--no-session-persistence'];
    if(live)cmd.push('--mcp-config',JSON.stringify({mcpServers:{live:{command:'/usr/local/bin/browser-mcp'}}}),'--allowedTools','mcp__live__browser','mcp__live__blender_check');
    return cmd;
  },
  // It prints only its last message, and one line of its own at the end after an error.
  // Only these count, so that a file or a test that it read cannot look like a limit.
  finalMessage:raw=>raw,
  errorMessage:output=>output.split('\n').map(line=>line.trim()).filter(Boolean).slice(-3)
    .findLast(line=>/^API Error|^(?:Invalid API key|Not logged in|Failed to authenticate|OAuth token)/i.test(line)||limits.some(([pattern])=>pattern.test(line)))||'',
  limits,
  modelName(model){
    const [,family,major,minor]=/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?$/.exec(model)||[];
    return family&&family[0].toUpperCase()+family.slice(1)+' '+major+(minor?'.'+minor:'');
  },
  // One read-only turn with a limit on its cost. The answer comes as JSON with what it
  // used, also when it ended with an error.
  analysis:({modelFlags,maxBudgetUsd})=>['claude',...modelFlags,'-p','--output-format','json','--max-budget-usd',String(maxBudgetUsd),'--no-session-persistence','--tools','Read,Grep,Glob'],
  readAnalysis(text){
    let data;
    try{data=JSON.parse(text.trim().split('\n').at(-1));}catch{return undefined;}
    const used=data.usage||{},cost={usd:Number(data.total_cost_usd)||0,
      input:(used.input_tokens||0)+(used.cache_read_input_tokens||0)+(used.cache_creation_input_tokens||0),output:used.output_tokens||0};
    if(!data.is_error&&typeof data.result==='string')return {text:data.result,cost};
    return {cost,error:data.result||'',overBudget:data.subtype==='error_max_budget_usd',reason:data.result||data.subtype};
  },
  // Asks for the usage windows without calling a model.
  usage:{
    command:['claude','-p','--input-format','stream-json','--output-format','stream-json','--verbose','--no-session-persistence','--tools',''],
    ask:[{type:'control_request',request_id:'usage',request:{subtype:'get_usage',skip_behaviors:true}}],
    read(event){
      if(event.type!=='control_response'||event.response?.request_id!=='usage')return;
      const {subscription_type:plan,rate_limits:limits}=event.response.response||{};
      return {plan,windows:[['five_hour',300],['seven_day',10080]].map(([name,minutes])=>limits?.[name]&&
        {minutes,usedPercent:limits[name].utilization_precise??limits[name].utilization,resetsAt:Date.parse(limits[name].resets_at)})};
    }
  },
  // Asks for the models of the account without calling one.
  listModels:{
    command:['claude','-p','--input-format','stream-json','--output-format','stream-json','--verbose','--no-session-persistence','--tools',''],
    ask:[{type:'control_request',request_id:'models',request:{subtype:'initialize'}}],
    read(event){
      if(event.type!=='control_response'||event.response?.request_id!=='models')return;
      // Its first entry is only the name of the usual one.
      return event.response.response?.models?.toSorted((a,b)=>Number(a.value==='default')-Number(b.value==='default'))
        .map(item=>({id:item.resolvedModel||item.value,name:item.displayName,efforts:item.supportedEffortLevels,usual:item.value==='default'}));
    }
  },
  // Both functions run inside the container, so they use only what they are given.
  activity:{
    // The session files of this turn. Those of its helpers are in a folder.
    files:function({path,home,dir,text,list,walk,add,files}){
      const session=text(path.join(home,'.branch-valet',path.basename(path.dirname(dir)),path.basename(dir)+'.session')).trim(),root=path.join(home,'.claude/projects');
      if(/^[\w-]+$/.test(session))for(const project of list(root)){
        const file=path.join(root,project.name,session);
        add(file+'.jsonl');walk(file,add);
      }
      return files.find(item=>path.basename(item.file)===session+'.jsonl');
    },
    step:function(item,{open,run,done,answered,restart}){
      const {content,stop_reason:stop}=item.message||{},parts=Array.isArray(content)?content:[];
      if(item.type==='assistant'){
        for(const part of parts)if(part.type==='tool_use')run(part.id,part.name==='Bash'?part.input?.command:'');
        if(stop==='end_turn'&&!open.size)answered();
      }else if(item.type==='user'){
        const results=parts.filter(part=>part.type==='tool_result');
        for(const part of results)done(part.tool_use_id);
        // A new message starts over. Nothing of an earlier turn is still open.
        if(!results.length&&!item.isMeta)restart();
      }
    }
  }
};
