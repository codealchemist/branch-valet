import {execFileSync} from 'node:child_process';
import {advisories} from './security.mjs';
import {scannerImage} from './osv-scanner.mjs';
import {requireMigrated} from './migrate.mjs';

requireMigrated();

const setup=process.argv.includes('--setup');
if(setup){
  try{execFileSync('docker',['image','inspect',scannerImage],{stdio:'ignore'});}
  catch{execFileSync('docker',['pull',scannerImage],{stdio:'inherit'});}
}
const db=await advisories.ensure(reason=>console.log('Waiting · '+reason),!setup);
console.log('Validated npm database',db.revision,new Date(db.updated).toISOString());
