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
    if(key==='r')return action(reopen);
    if(key==='l'){selected=1;return keyEnter();}
    if(key!=='\r'&&key!=='\n')return;
    return keyEnter();
  }
  async function keyEnter(){
    if(selected===0)return action(reopen);
    if(selected===1){
      busy=true;notice='';view='logs';logs='Loading app log…';paint();
      try{logs=String(await log());}catch(error){logs='Could not read app log: '+error.message;}
      busy=false;paint();return;
    }
    return stopNow();
  }
  function lines(width=80,height=24){
    const clip=line=>line.length>width?line.slice(0,Math.max(0,width-1))+'…':line;
    if(stopped)return [clip('Docker runner stopped.')];
    if(view==='logs'){
      const body=logs.split('\n').slice(-Math.max(1,height-6));
      return [clip('Docker runner · app logs'),'','',...body.map(clip),'',clip('b / Esc  Back to menu     q  Stop runner')];
    }
    return [
      clip('Docker runner · app running'),'',
      clip('App: '+url),
      clip('Browser: '+(browser||'not found; try reopen browser')),'',
      ...choices.map((choice,index)=>clip((index===selected?'> ':'  ')+choice)),
      ...(notice?['',...notice.split('\n').map(clip)]:[]),
      '',clip('↑/↓ move   Enter choose   r browser   l logs   q stop')
    ];
  }
  return {key,lines};
}
