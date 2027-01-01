import {execFile} from 'node:child_process';
import {color,footerRow,menuButton,menuDivider,wrapButtons} from './dashboard.mjs';
import stringWidth from 'string-width';
import {emitKeypressEvents} from 'node:readline';
import {PassThrough} from 'node:stream';
import {promisify} from 'node:util';
import {adapters,agentName} from './agent-adapters.mjs';
import {readModels,validModel} from './account-models.mjs';
import {turnModel} from './agent-models.mjs';
import {saveStandardModel} from './settings.mjs';

const exec=promisify(execFile);
export async function listLocalModels(provider){
  try{
    return (await adapters.get(provider).localModels(exec)).filter(validModel);
  }catch{
    return (await readModels(provider)).models.map(item=>item.id);
  }
}

export async function chooseStandardModel(provider,{list=listLocalModels,input=process.stdin,output=process.stdout}={}){
  const name=agentName(provider),current=turnModel(provider).model;
  const models=await list(provider);
  if(!models.length)return 'No local models found.';
  const width=()=>Math.max(40,output.columns||80),at=models.indexOf(current);
  let selected=at<0?0:at,number='';
  const lines=()=>{
    const cells=width(),buttons=models.map((model,index)=>menuButton({shortcut:String(index+1),label:model+(model===current?' · current':'')},index===selected));
    return [menuDivider(cells,[name,'Default model']),...wrapButtons(buttons,cells,stringWidth),
      color('←→ move   Type a number   Enter select   Esc cancel'+(number?'   #'+number:''),'90')].map(line=>footerRow(line,cells));
  };
  const draw=()=>output.write('\x1b[2J\x1b[H'+lines().join('\n')+'\x1b[J');
  const keys=new PassThrough(),wasRaw=Boolean(input.isRaw),wasPaused=input.isPaused();
  emitKeypressEvents(keys);
  try{
    const model=await new Promise(resolve=>{
      keys.on('keypress',(text,key)=>{
        if(key.name==='escape'||key.name==='q'||(key.ctrl&&key.name==='c'))return resolve();
        if(key.name==='return'||key.name==='enter'){
          if(!number||models[Number(number)-1])resolve(models[selected]);
          return;
        }
        if(/^\d$/.test(text)){
          number+=text;
          if(models[Number(number)-1])selected=Number(number)-1;
        }else{
          number='';
          if(['left','up','k'].includes(key.name))selected=(selected+models.length-1)%models.length;
          else if(['right','down','j'].includes(key.name))selected=(selected+1)%models.length;
        }
        draw();
      });
      keys.on('end',resolve);
      input.setRawMode(true);input.pipe(keys);
      output.on('resize',draw);draw();
    });
    if(!model)return 'Selection cancelled.';
    saveStandardModel(provider,model);
    return name+' standard model · '+model;
  }finally{
    output.off('resize',draw);input.unpipe(keys);keys.destroy();
    input.setRawMode(wasRaw);
    if(wasPaused)input.pause();
    output.write('\x1b[?25h\x1b[2J\x1b[H');
  }
}
