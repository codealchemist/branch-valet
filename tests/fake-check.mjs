// Stands in for textPrivacy(): finds the given values, and masks rejected ones.
import {outbox} from '../src/outbox.mjs';

export function fakeCheck(values={}){
  const calls=[];
  const check=async({texts,cleared=[],...rest})=>{
    calls.push({texts,cleared,...rest});
    const items=Object.entries(values).flatMap(([value,type])=>texts.filter(({text})=>text.includes(value)&&!cleared.includes(value.length+type))
      .map(({place,scope})=>({key:value.length+type,hash:'h',type,title:type,path:place,scope,line:1,count:1,preview:'masked',allowable:type==='email'})));
    return {items,problems:[],remove:(text,keys)=>Object.entries(values).filter(([value,type])=>keys.includes(value.length+type)).reduce((left,[value])=>left.replaceAll(value,'[removed]'),text)};
  };
  return Object.assign(check,{calls});
}
export const fakePosts=(repo,check=fakeCheck())=>outbox({repo,check});
