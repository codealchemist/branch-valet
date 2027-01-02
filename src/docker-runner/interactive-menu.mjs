export function createInteractiveMenu({url,browser,log,reopen,stop,paint=()=>{}}){
  let view='menu',selected=0,logs='',notice='',busy=false,stopped=false;
  const choices=['Reopen browser','Show app logs','Stop Docker runner'];
  async function action(run){
    if(busy)return false;
    busy=true;notice='';paint();
    try{await run();return true;}
    catch(error){notice=error.message;return false;}
    finally{busy=false;paint();}
  }
  async function stopNow(){if(await action(stop)){stopped=true;paint();return true;}return false;}
  async function key(key){
    if(busy||stopped)return;
    if(key==='q'||key==='\x03')return stopNow();
    if(view==='logs'){
      if(key==='b'||key==='\x1b'||key==='\x7f'||key==='\b'){view='menu';notice='';paint();}
      return;
    }
    const step={'\x1b[A':-1,k:-1,'\x1b[B':1,j:1}[key];
    if(step){selected=(selected+step+choices.length)%choices.length;paint();return;}
    if(key==='r'){await action(reopen);return;}
    if(key==='l'){selected=1;return keyEnter();}
    if(key!=='\r'&&key!=='\n')return;
    return keyEnter();
  }
  async function keyEnter(){
    if(selected===0){await action(reopen);return;}
    if(selected===1){
      busy=true;notice='';view='logs';logs='Loading app log…';paint();
      try{logs=String(await log());}catch(error){logs='Could not read app log: '+error.message;}
      busy=false;paint();return;
    }
    return stopNow();
  }
  function lines(width=80,height=24){
    const clip=line=>line.length>width?line.slice(0,Math.max(0,width-1))+'…':line;
    const row=(text,on)=>on?'\x1b[30;103m'+clip('> '+text)+'\x1b[0m':clip('  '+text);
    const title='\x1b[1;36m'+clip('BranchValet · Docker runner')+'\x1b[0m';
    if(stopped)return [clip('Docker runner stopped.')];
    if(view==='logs'){
      const body=logs.split('\n').slice(-Math.max(1,height-7));
      return [title,'',clip('  App logs'),'','',...body.map(clip),'',clip('b / Esc back   q stop')];
    }
    return [
      title,'',
      ...choices.map((choice,index)=>row(choice,index===selected)),
      '',clip('  │ App: '+url),
      clip('  │ Browser: '+(browser||'not found; try reopen browser')),
      ...(notice?['',...notice.split('\n').map(text=>clip('  '+text))]:[]),
      '',clip('↑/↓ move   Enter choose   r reopen   l logs   q stop')
    ];
  }
  return {key,lines};
}
