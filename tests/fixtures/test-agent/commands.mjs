// The smallest complete adapter. docs/adding-an-agent.md explains each part.
export default {
  model:({model,effort})=>['--model',model,'--effort',effort],
  edit:message=>['test-agent',message],
  discussion:prompt=>['test-agent','--read-only',prompt],
  report:live=>['test-agent','--read-only',...(live?['--browser','/usr/local/bin/browser-mcp']:[]),'-'],
  draft:({id,modelFlags,measure})=>measure(['test-agent',...modelFlags,'--read-only','--session',id,'-']),
  finalMessage:raw=>raw,
  errorMessage:output=>output.trim().split('\n').at(-1),
  limits:[[/^LIMIT$/,()=>({})]],
  forget:'test-agent forget "$1"',
  keepAuth:"const login=read('/from/.test-agent/auth.json');if(login)write('/to/auth.json',login);",
  restoreAuth:"const login=read('/from/auth.json');if(login){fs.mkdirSync('/home/agent/.test-agent',{recursive:true,mode:0o700});write('/home/agent/.test-agent/auth.json',login);}",
  analysis:()=>['test-agent','analysis'],
  readAnalysis:text=>({text,cost:{usd:0,input:0,output:0}})
};
