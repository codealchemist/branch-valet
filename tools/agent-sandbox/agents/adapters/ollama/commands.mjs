// What BranchValet knows about Pi with a local Ollama. Checked with Pi 1.12.0. See docs/adding-an-agent.md.

const quiet=['--offline','--no-approve'];
const reading=['--tools','read,grep,find,ls','--exclude-tools','bash,edit,write,mcp__*','--no-mcp',...quiet];
const seeing=['--tools','read,grep,find,ls,bash','--exclude-tools','edit,write','--no-mcp',...quiet];
const live=['--tools','read,grep,find,ls,bash,mcp__live__*','--exclude-tools','edit,write',...quiet];
const writing=['--tools','read,bash,edit,write,grep,find,ls','--no-mcp',...quiet];

export default {
  keepAuth:'',
  restoreAuth:'',
  draft:({id,modelFlags,measure})=>measure(['ollama',...modelFlags,...reading,'--session-id',id,'--print']),
  forget:'find /home/agent/.ollama/sessions -type f -name "*_$1.jsonl" -delete',
  edit:message=>['ollama',...writing,message],
  model:({model,effort})=>['--provider','ollama','--model',model,'--thinking',effort],
  discussion:prompt=>['ollama',...reading,prompt],
  report:liveOn=>['ollama',...(liveOn?live:reading),'--print'],
  finalMessage:raw=>raw,
  errorMessage:output=>output.trim().split('\n').filter(Boolean).at(-1)||'',
  async localModels(exec){
    const {stdout}=await exec('ollama',['list'],{timeout:5000});
    return stdout.trim().split('\n').slice(1).map(line=>line.trim().split(/\s+/)[0]).filter(id=>!id.endsWith(':cloud'));
  },
  listModels:{
    command:['sh','/opt/agent-guides/adapters/ollama/list-models.sh'],
    read:({models})=>models
  },
  modelName:model=>model
};
