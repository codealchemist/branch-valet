// The few parts of a browser that the usage page needs, so that a test can load and draw
// every view without one.
import {setTimeout as wait} from 'node:timers/promises';

class Item{
  constructor(name){Object.assign(this,{localName:name,nodeName:name,nodeType:name==='#text'?3:1,childNodes:[],attributes:[],parentNode:null,listeners:{},data:'',clientWidth:900,clientHeight:500,offsetWidth:100,offsetHeight:40});
    this.style={setProperty(key,value){this[key]=value;}};}
  get firstChild(){return this.childNodes[0]||null;}
  get nextSibling(){const all=this.parentNode?.childNodes||[];return all[all.indexOf(this)+1]||null;}
  insertBefore(child,next){
    child.remove();child.parentNode=this;
    this.childNodes.splice(next?this.childNodes.indexOf(next):this.childNodes.length,0,child);
    return child;
  }
  appendChild(child){return this.insertBefore(child,null);}
  removeChild(child){this.childNodes.splice(this.childNodes.indexOf(child),1);child.parentNode=null;return child;}
  remove(){this.parentNode?.removeChild(this);}
  setAttribute(key,value){this.removeAttribute(key);this.attributes.push({name:key,value:String(value)});}
  removeAttribute(key){this.attributes=this.attributes.filter(item=>item.name!==key);}
  getAttribute(key){return this.attributes.find(item=>item.name===key)?.value??null;}
  addEventListener(key,listener){this.listeners[key]=listener;}
  removeEventListener(key){delete this.listeners[key];}
  get textContent(){return this.nodeType===3?String(this.data):this.childNodes.map(child=>child.textContent).join('');}
  set textContent(value){this.childNodes=[];if(value)this.appendChild(Object.assign(new Item('#text'),{data:value}));}
  // Every element inside that passes.
  all(test){return this.childNodes.flatMap(child=>child.nodeType===3?[]:[...(test(child)?[child]:[]),...child.all(test)]);}
  press(key='click',event={}){this.listeners[Object.keys(this.listeners).find(name=>name.toLowerCase().startsWith(key))].call(this,{type:key,currentTarget:this,target:this,...event});}
}

// close: what stops the page. The names of the browser stay until then.
export function fakePage(t,close){
  const root=new Item('main'),undo=[],names={
    document:{createElement:name=>new Item(name),createElementNS:(_,name)=>new Item(name),createTextNode:data=>Object.assign(new Item('#text'),{data})},
    history:{replaceState(){}},ResizeObserver:class{observe(){}disconnect(){}},innerWidth:1200,innerHeight:800,addEventListener(){},removeEventListener(){}
  };
  for(const [key,value] of Object.entries(names)){
    const before=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
    undo.push(()=>before?Object.defineProperty(globalThis,key,before):delete globalThis[key]);
  }
  // Preact cleans up after its next frame.
  t.after(async()=>{close(root);await wait(100);for(const restore of undo)restore();});
  return root;
}
