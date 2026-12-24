// Asks one question to the real tool program of the Duet session.
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

export async function call(t,folder,name,args={}){
  const child=spawn(process.execPath,[fileURLToPath(new URL('../src/duet-tools.mjs',import.meta.url)),'serve',folder,folder],{stdio:['pipe','pipe','inherit']});
  t.after(()=>child.kill());
  let text='';
  const answer=new Promise(done=>child.stdout.on('data',data=>{text+=data;if(text.includes('\n'))done(JSON.parse(text));}));
  child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})+'\n');
  return (await answer).result.content.map(item=>item.text).join('\n');
}
