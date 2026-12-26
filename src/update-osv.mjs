import {execFileSync} from 'node:child_process';
import {advisories} from './security.mjs';
import {recordPull,toolImages} from './tool-images.mjs';
import {requireMigrated} from './migrate.mjs';

requireMigrated();

const setup=process.argv.includes('--setup');
if(setup)for(const image of toolImages){
  try{execFileSync('docker',['image','inspect',image],{stdio:'ignore'});}
  catch{execFileSync('docker',['pull',image],{stdio:'inherit'});recordPull(image);}
}
const db=await advisories.ensure(reason=>console.log('Waiting · '+reason),!setup);
console.log('Validated npm database',db.revision,new Date(db.updated).toISOString());
