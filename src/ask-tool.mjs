// Asks the tool of an agent, inside its container, something that it answers without calling
// a model, so it uses nothing. The adapter says how: command, ask, the lines to send, and
// read, which gets each line of the output and returns the answer when it is there.
import {spawn} from 'node:child_process';

export function askTool(agent,{command,ask=[],read},start=spawn){
  return new Promise((resolve,reject)=>{
    const child=start('docker',['exec','-i','-w','/tmp','branch-valet-agent-'+agent,'timeout','-k','2','30',...command],{stdio:['pipe','pipe','ignore']});
    let rest='',found;
    // A console or a job that wants to end does not wait for an answer.
    for(const item of [child,child.stdin,child.stdout])item.unref?.();
    const limit=setTimeout(()=>child.kill('SIGKILL'),35000).unref();
    child.stdin.on('error',()=>{});
    child.stdin.write(ask.map(item=>JSON.stringify(item)+'\n').join(''));
    child.stdout.setEncoding('utf8').on('data',text=>{
      const lines=(rest+text).split('\n');rest=lines.pop();
      for(const line of lines)try{found??=read(JSON.parse(line));}catch{}
      if(found)child.stdin.end();
    });
    child.once('error',reject);
    child.once('close',()=>{clearTimeout(limit);resolve(found);});
  });
}
