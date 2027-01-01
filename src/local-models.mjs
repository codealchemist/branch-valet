import {execFile} from 'node:child_process';
import {createInterface} from 'node:readline';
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
  output.write('Reading installed models…\n');
  const models=await list(provider);
  if(!models.length)return 'No local models found.';
  output.write(name+' default for standard-level work · '+current+'\n');
  models.forEach((model,i)=>output.write((i+1)+'. '+model+(model===current?' · current':'')+'\n'));
  const menu=createInterface({input,output});
  try{
    output.write('Choose a number, or press Enter to cancel: ');
    for await(const answer of menu){
      const key=answer.trim();
      if(!key||key==='q')break;
      const selected=/^[1-9]\d*$/.test(key)&&models[Number(key)-1];
      if(selected){
        saveStandardModel(provider,selected);
        return name+' standard model · '+selected;
      }
      output.write('Choose 1–'+models.length+', or press Enter to cancel: ');
    }
    return 'Selection cancelled.';
  }finally{menu.close();}
}
