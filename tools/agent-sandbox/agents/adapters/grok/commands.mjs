// What BranchValet knows about Grok Build. Checked with 1.0.121. See docs/adding-an-agent.md.

// An empty --tools means all of them. search_tool and use_tool reach MCP servers, and
// --tools does not remove them.
const quiet=['--disable-web-search','--no-subagents'];
const reading=['--tools','read_file,grep,list_dir','--disallowed-tools','search_tool,use_tool',...quiet];
const nothing=['--tools','list_dir','--disallowed-tools','list_dir,search_tool,use_tool',...quiet];
const browser=['--agent','/opt/agent-guides/adapters/grok/live.md','--tools','list_dir','--disallowed-tools','list_dir',...quiet,'--always-approve'];
const stdin=['-p','-'];

export default {
  cleanAuth:`const login=read('/to/auth.json');
for(const name of fs.readdirSync('/to'))fs.rmSync('/to/'+name,{recursive:true,force:true});
if(login)write('/to/auth.json',login);`,
  draft:({id,resume,modelFlags,measure})=>measure(['grok',...modelFlags,...reading,resume?'--resume':'--session-id',id,...stdin]),
  forget:'find /home/agent/.grok/sessions -mindepth 2 -maxdepth 2 -type d -name "$1" -exec rm -rf {} +',
  edit:message=>['grok','--always-approve',message],
  model:({model,effort})=>['--model',model,'--effort',effort],
  discussion:prompt=>['grok',...reading,prompt],
  report:live=>['grok',...(live?browser:nothing),...stdin],
  finalMessage:raw=>raw,
  // Its last line after an error, such as "Error: rate_limit: You ran out of credits".
  errorMessage:output=>(/^Error: (?:[a-z_]+: )?(.+)$/.exec(output.trim().split('\n').at(-1))||[])[1]||'',
  // It does not say when a limit ends.
  limits:[
    [/^You['’]ve (?:reached your free Grok Build usage limit|hit the rate limit for your plan)|^You ran out of credits|^You hit your (?:weekly|free usage) limit|subscription:free-usage-exhausted|\bspending-limit\b/i,()=>({window:'usage'})]
  ],
  modelName(model){
    const [,version]=/^grok-([\d.]+)$/.exec(model)||[];
    return version&&'Grok '+version;
  }
};
