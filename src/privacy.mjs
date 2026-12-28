// Finds data that a push or a post would publish by accident: keys, credentials and
// personal data. Runs on the host. Findings carry the place, the rule, a masked
// preview and a keyed hash. They never carry the value itself.
import {createHmac,randomBytes} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync,linkSync,rmSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {clean} from './pr-model.mjs';
import {scanSecrets} from './secret-scanner.mjs';

export const POLICY='.branch-valet/privacy.json';
// Everything here changes what BranchValet does for all who work on the repository.
export const ownSettings=path=>/^\.branch-valet\//i.test(path||'');
// strict: accepted one by one, and a project policy cannot allow it.
// secret: a push shows it in the Security step, and the rest in Privacy.
export const TYPES={
  'private-key':{label:'Private key',strict:true,secret:true},
  'public-key':{label:'Public key or certificate',strict:true,secret:true},
  credential:{label:'Credential',strict:true,secret:true},
  email:{label:'Email address'},
  phone:{label:'Phone number'},
  id:{label:'Personal ID number'},
  card:{label:'Payment card number'},
  bank:{label:'Bank account number'},
  name:{label:'Name of a collaborator'},
  path:{label:'Personal folder path',low:true},
  host:{label:'Internal host or IP address',low:true},
  image:{label:'New image to look at'},
  file:{label:'File to check by hand'},
  policy:{label:'BranchValet settings change',strict:true}
};
// Only a person can tell what it shows.
const unread=({type})=>['image','file'].includes(type);
export const isSecret=item=>Boolean(TYPES[item.type]?.secret);
// Text on GitHub has no path. A policy entry names it this way instead.
export const SCOPES=['github:issues','github:pulls','github:reviews'];
export const allowable=Object.keys(TYPES).filter(type=>!TYPES[type].strict);

// The hashes are keyed with a local secret. Without it, a hash of an email or a
// phone number could be reversed by trying candidates.
let secret;
export function hashKey(root=process.env.DISPATCH_STATE_DIR||join(homedir(),'.branch-valet')){
  const file=join(root,'privacy.key');
  const read=()=>{const key=readFileSync(file);if(key.length!==32)throw Error('Invalid privacy key in '+file+'.');return key;};
  try{return read();}catch(e){if(e.code!=='ENOENT')throw e;}
  mkdirSync(root,{recursive:true,mode:0o700});
  const temp=file+'.'+process.pid+'.'+randomBytes(4).toString('hex');
  writeFileSync(temp,randomBytes(32),{mode:0o600});
  // Both consoles can get here at once. The first one wins.
  try{linkSync(temp,file);}catch(e){if(e.code!=='EEXIST')throw e;}finally{rmSync(temp,{force:true});}
  return read();
}
const digest=(...parts)=>createHmac('sha256',secret||=hashKey()).update(JSON.stringify(parts)).digest('hex').slice(0,40);
const plainValue=value=>String(value).replace(/\\[nrt]|\s+/g,'');
export const valueHash=value=>digest('value',plainValue(value));

const digits=text=>text.replace(/\D/g,'');
function luhn(number){
  let sum=0;
  [...number].reverse().forEach((c,i)=>{let n=Number(c);if(i%2){n*=2;if(n>9)n-=9;}sum+=n;});
  return sum%10===0;
}
const weighted=(number,weights)=>weights.reduce((sum,w,i)=>sum+w*Number(number[i]),0);
function cuit(number){
  if(!/^(?:20|2[3-7]|30|33|34)\d{9}$/.test(number))return false;
  const check=(11-weighted(number,[5,4,3,2,7,6,5,4,3,2])%11)%11;
  return check<10&&check===Number(number[10]);
}
const cbuBlock=(text,weights)=>(10-weighted(text,weights)%10)%10===Number(text.at(-1));
const cbu=number=>!/^0+$/.test(number)&&cbuBlock(number.slice(0,8),[7,1,3,9,7,1,3])&&cbuBlock(number.slice(8),[3,9,7,1,3,9,7,1,3,9,7,1,3]);
function iban(text){
  const value=text.replace(/ /g,'');
  if(value.length<15||value.length>34)return false;
  let rest=0;
  for(const c of value.slice(4)+value.slice(0,4))for(const d of String(parseInt(c,36)))rest=(rest*10+Number(d))%97;
  return rest===1;
}
// Numbers that payment providers publish for tests.
const TEST_CARDS=new Set(['4242424242424242','4000056655665556','4111111111111111','4012888888881881','5555555555554444','5200828282828210',
  '5105105105105100','2223003122003222','378282246310005','371449635398431','6011111111111117','6011000990139424']);
const cardNumber=number=>/^(?:4\d{15}|5[1-5]\d{14}|2(?:2[2-9]|[3-6]\d|7[01])\d{13}|3[47]\d{13}|6(?:011|5\d\d|4[4-9]\d)\d{12})$/.test(number)&&luhn(number)&&!TEST_CARDS.has(number)&&!/^(\d)\1+$/.test(number);

const PLACEHOLDER=/^(?:[x*.•_-]+|<.*|\[.*|\$.*|%.*|\{.*|(?:your|my|the|some|insert|replace)[-_ ].*|change[-_ ]?(?:me|this|it).*|(?:example|sample|dummy|fake|placeholder|redacted|secret|password|passwd|token|test|todo|none|null|undefined|true|false)[-_ ]?\d{0,3})$/i;
const RESERVED=/(?:^|\.)(?:example\.(?:com|net|org)|example|test|invalid|localhost)$/i;
const NOT_TLD=/\.(?:png|jpe?g|gif|svg|webp|ico|js|mjs|cjs|ts|tsx|jsx|css|html?|json|md|py|sh|ya?ml|toml|lock|txt|map|service|local|internal)$/i;
function realEmail(value){
  const [user,host]=value.toLowerCase().split('@');
  return !RESERVED.test(host)&&!NOT_TLD.test(host)&&host!=='users.noreply.github.com'&&!/^(?:no-?reply|do-?not-?reply|git)$/.test(user);
}
const GENERIC_USER=/^(?:user|username|users|me|you|yourname|your[-_]?(?:user|name|username)|name|someone|shared|public|default|runner|node|agent|app|ubuntu|debian|vscode|codespace|circleci|travis|vagrant|jenkins|git|www-data|postgres|blender|pi|root|admin|dev|test|linuxbrew|example|home|all users|default user)$/i;

const b64='[A-Za-z0-9+/=]';
// One line break in a key block: a real one, an escaped one in a string, or a
// line of a diff.
const br=String.raw`(?:\\r|\\n|\r|\n|\\?["'][ \t]*[+,]?|[ \t+>|#*]|-(?!-))`;
const pem=(name,extra='')=>new RegExp('-----BEGIN '+name+'-----'+br+'*(?:(?:[A-Za-z0-9-]+: [^\\n\\\\]*'+br+'+)+)?(?:'+b64+'{16,})(?:'+b64+'|'+br+')*(?:-----END '+name+'-----)?'+extra,'g');
const PRIVATE='(?:(?:RSA |EC |DSA |OPENSSH |ENCRYPTED |ANY )?PRIVATE KEY|PGP PRIVATE KEY BLOCK|SSH2 ENCRYPTED PRIVATE KEY)';
const PUBLIC='(?:(?:RSA |EC |DSA )?PUBLIC KEY|PGP PUBLIC KEY BLOCK|(?:X509 |TRUSTED )?CERTIFICATE|(?:NEW )?CERTIFICATE REQUEST|PKCS7)';

// Each rule: [type, title, pattern, accept(value, match), group]
const RULES=[
  ['private-key','Private key',pem(PRIVATE)],
  ['private-key','PuTTY private key',/PuTTY-User-Key-File-\d:[\s\S]*?(?:Private-MAC: \w+|$)/g],
  ['private-key','age private key',/AGE-SECRET-KEY-1[A-Z0-9]{20,}/g],
  ['public-key','Public key or certificate',pem(PUBLIC)],
  ['public-key','SSH2 public key',/---- BEGIN SSH2 PUBLIC KEY ----[\s\S]*?AAAA[\w+/]{20}[\s\S]*?---- END SSH2 PUBLIC KEY ----/g],
  // The comment after an SSH key often names a person and a computer.
  ['public-key','SSH public key',/\b(?:ssh-(?:rsa|dss|ed25519)|ecdsa-sha2-nistp\d+|sk-(?:ssh-ed25519|ecdsa-sha2-nistp256)@openssh\.com) AAAA[A-Za-z0-9+/=]{40,}(?: [^\s"'\\]+@[^\s"'\\]+)?/g],
  ['credential','Password in a connection address',/\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@"'`<>]*:([^\s@/"'`<>]{3,})@[^\s"'`<>]+/gi,value=>!PLACEHOLDER.test(value),1],
  ['credential','Password or secret written in the file',/(?:password|passwd|pwd|passphrase|secret|api[-_]?key|access[-_]?key|private[-_]?key|auth[-_]?token|access[-_]?token|client[-_]?secret|contraseña|clave)["'\]]*\s*(?:=>|[:=])\s*(["'`])((?:(?!\1)[^\n\\]){8,200})\1/gi,
    value=>!PLACEHOLDER.test(value)&&!/\$\{|\{\{|\s|^\+|\+$/.test(value)&&/[^A-Za-z_./-]/.test(value)&&/[A-Za-z]/.test(value),2],
  ['email','Email address',/(?<![\w.+%/:-])[A-Za-z0-9](?:[\w.+%-]{0,62}[A-Za-z0-9])?@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24}(?![\w-])/g,realEmail],
  ['bank','IBAN',/(?<![A-Za-z0-9])[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?(?![A-Za-z0-9])/g,iban],
  ['bank','CBU or CVU',/(?<![\w.])\d{22}(?![\w.])/g,cbu],
  ['card','Payment card number',/(?<![\w.+-])\d(?:[ -]?\d){14,15}(?![\w-]|\.\d)/g,value=>cardNumber(digits(value))&&/^(?:\d+|\d{4}([ -])\d{4}\1\d{4}\1\d{4}|\d{4}([ -])\d{6}\2\d{5})$/.test(value)],
  ['id','CUIT or CUIL',/(?<![\w.-])\d{2}-\d{8}-\d(?![\w-])/g,value=>cuit(digits(value))],
  ['id','CUIT or CUIL',/\bCUI[TL]\b\W{0,5}(\d{11})\b/gi,cuit,1],
  ['id','Identity document number',/\b(?:DNI|documento|passport|pasaporte)\b(?:\s*(?:n[°ºo.]*|number|:|=|#|["']))*\s*["']?((?:\d{1,2}\.\d{3}\.\d{3}|\d{7,9}|[A-Z]{1,3}\d{6,8}))\b/gi,null,1],
  ['id','US social security number',/(?<![\w-])(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}(?![\w-])/g,value=>!['078-05-1120','219-09-9999','123-45-6789'].includes(value)],
  // 555-01xx numbers are reserved for fiction.
  ['phone','Phone number',/(?<![\w.)+/-])\+[1-9]\d{0,2}(?:[ ().-]{0,2}\d){7,13}(?![\w]|[.:]\d)/g,value=>digits(value).length>=9&&digits(value).length<=15&&!/55501\d\d$/.test(digits(value))&&!/^\+\d+\.\d+$/.test(value)&&!/^\+?(\d)\1+$/.test(value)],
  ['phone','Phone number',/\b(?:phone|mobile|telephone|tel|cel|celular|tel[eé]fono|whatsapp)\b["']?\s*(?:n[°ºo.]*\s*)?[:=]\s*["']?(\(?\d(?:[ ().-]{0,2}\d){7,14})(?!\w)/gi,value=>digits(value).length>=8&&!/55501\d\d$/.test(digits(value))&&!/^(\d)\1+$/.test(digits(value)),1],
  ['path','Personal folder path',/(?<![\w.])(?:\/Users\/|\/home\/|[A-Za-z]:\\{1,2}Users\\{1,2})([A-Za-z0-9][\w.-]*)/g,(value,match)=>!GENERIC_USER.test(match[1])],
  ['host','Private IP address',/(?<![\w.])(?:10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2})(?![\w]|\.\d)/g,value=>value.split('.').every(n=>Number(n)<256)&&!/\.0$|^(?:192\.168\.[01]\.1|10\.0\.[0-2]\.[12])$/.test(value)],
  ['host','Internal host name',/(?:\/\/|@)((?:[a-z0-9-]+\.)+(?:internal|corp|lan|intranet|local|home\.arpa))(?![\w.-]*\w)/gi,value=>!/^(?:host|gateway|kubernetes|metadata\.google)\.?(?:docker)?\.internal$|\.svc\.cluster\.local$/i.test(value),1]
];

// JSON Web Keys: "d" (or "k" for symmetric keys) is the private part.
function webKeys(text){
  const found=[];
  for(const match of text.matchAll(/\\?"kty\\?"\s*:\s*\\?"(RSA|EC|OKP|oct)\\?"/g)){
    const from=text.lastIndexOf('{',match.index),to=text.indexOf('}',match.index);
    if(from<0||to<0||to-from>20000)continue;
    const value=text.slice(from,to+1),has=name=>new RegExp('\\\\?"'+name+'\\\\?"\\s*:\\s*\\\\?"[\\w-]{16,}').test(value);
    if(has('d')||has('k'))found.push({type:'private-key',title:'Private JSON Web Key',value,index:from});
    else if(has('n')||has('x'))found.push({type:'public-key',title:'Public JSON Web Key',value,index:from});
  }
  return found;
}
const escaped=text=>text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');

// Everything the built-in rules see in a text: [{type, title, value, index}].
export function detect(text,{people=[]}={}){
  const found=webKeys(text);
  for(const [type,title,pattern,accept,group=0] of RULES){
    for(const match of text.matchAll(pattern)){
      const value=match[group];
      if(!value||(accept&&!accept(value,match)))continue;
      found.push({type,title,value,index:match.index+(group?match[0].lastIndexOf(value):0)});
    }
  }
  if(people.length){
    const names=new RegExp('(?<![\\p{L}\\p{N}])(?:'+people.map(name=>escaped(name).replace(/\s+/g,'\\s+')).join('|')+')(?![\\p{L}\\p{N}])','giu');
    for(const match of text.matchAll(names))found.push({type:'name',title:'Name of a collaborator',value:match[0],index:match.index});
  }
  // A value inside a larger finding, such as an email in an SSH key, is part of it.
  const strict=found.filter(item=>TYPES[item.type].strict);
  return found.filter(item=>!strict.some(outer=>outer!==item&&outer.value.length>item.value.length&&outer.index<=item.index&&outer.index+outer.value.length>=item.index+item.value.length))
    .sort((a,b)=>a.index-b.index);
}

// Reads a file as text whatever its attributes, name or encoding say.
export function readText(buffer){
  if(buffer[0]===0xff&&buffer[1]===0xfe)return {text:buffer.toString('utf16le').slice(1),binary:false};
  if(buffer[0]===0xfe&&buffer[1]===0xff)return {text:Buffer.from(buffer.subarray(0,buffer.length&~1)).swap16().toString('utf16le').slice(1),binary:false};
  if(!buffer.subarray(0,8000).includes(0))return {text:buffer.toString('utf8'),binary:false};
  // Without the zero bytes, text in a binary or UTF-16 file reads normally.
  return {text:buffer.toString('latin1').replaceAll('\0',''),binary:true};
}
// Key files without text headers. The content decides, not the name.
export function keyFile(buffer){
  if(['feedfeed','cececece'].includes(buffer.subarray(0,4).toString('hex')))return ['private-key','Java key store'];
  if(buffer.length>8&&buffer.readUInt32LE(0)===0x9aa2d903)return ['private-key','KeePass password database'];
  if(buffer[0]!==0x30||buffer.length<40)return null;
  const long=buffer[1]&0x80?buffer[1]&0x7f:0;
  if(long>4)return null;
  const start=2+long,size=long?buffer.readUIntBE(2,long):buffer[1];
  if(start+size!==buffer.length)return null;
  const next=buffer.subarray(start,start+3).toString('hex');
  if(next==='020103')return ['private-key','PKCS #12 key store'];
  if(next==='020100'||next==='020101')return ['private-key','Private key in binary form'];
  // An encrypted private key names its algorithm: PBES2 or PKCS #12 encryption.
  if(/^30/.test(next)&&/^30..(?:..)?06(?:092a864886f70d01050d|0b2a864886f70d010c01|0a2a864886f70d010c01)/.test(buffer.subarray(start,start+16).toString('hex')))return ['private-key','Encrypted private key in binary form'];
  return next.startsWith('30')?['public-key','Certificate or public key in binary form']:null;
}
const ENV_FILE=/(?:^|\/)\.env(?:\.(?!example$|sample$|template$|dist$|defaults?$)[\w.-]+)?$/i;
const NEW_ONLY=/\.(?:png|jpe?g|gif|webp|bmp|tiff?|heic|heif|avif)$/i;
const OPAQUE=/\.(?:pdf|docx?|xlsx?|pptx?|odt|ods|odp|sqlite3?|db|mdb|accdb|dump|bak|zip|tar|t?gz|tgz|bz2|xz|zst|7z|rar)$/i;

const first=text=>[...text][0]||'';
export function preview({type,value}){
  const size=value.length+' characters';
  switch(type){
    case 'email':{const [user,host]=value.split('@');return first(user)+'…@…'+host.slice(host.lastIndexOf('.'));}
    case 'phone':case 'card':case 'id':case 'bank':return '…'+digits(value).slice(-2)+' · '+digits(value).length+' digits';
    case 'name':return value.split(/\s+/).map(part=>first(part)+'…').join(' ');
    case 'path':return value.replace(/([A-Za-z0-9])[\w.-]*$/,'$1…');
    case 'host':return /^[\d.]+$/.test(value)?value.split('.').slice(0,2).join('.')+'.…':first(value)+'…'+value.slice(value.lastIndexOf('.'));
    default:return size;
  }
}

// Allowed personal data of a project. Read from the base branch only.
export function parsePolicy(text){
  if(!text)return {allow:[],problems:[]};
  let data;
  try{data=JSON.parse(text);}catch{return {allow:[],problems:[POLICY+' is not valid JSON']};}
  if(!Array.isArray(data?.allow))return {allow:[],problems:[POLICY+' needs an "allow" list']};
  const allow=[],problems=[];
  data.allow.forEach((entry,i)=>{
    const where=POLICY+' entry '+(i+1),types=[entry?.type].flat();
    if(typeof entry?.path!=='string'||!entry.path.trim())problems.push(where+' needs a path');
    else if(typeof entry.reason!=='string'||!entry.reason.trim())problems.push(where+' needs a reason');
    else if(!types.length||types.some(type=>!allowable.includes(type)))problems.push(where+' needs a type: '+allowable.join(', '));
    else if(/^github:/.test(entry.path.trim())){
      const scope=entry.path.trim();
      if(SCOPES.includes(scope))allow.push({types,scope});
      else problems.push(where+' needs one of these for text on GitHub: '+SCOPES.join(', '));
    }
    else allow.push({types,test:glob(entry.path.trim())});
  });
  return {allow,problems};
}
// * matches within one folder, ** across folders.
function glob(pattern){
  const source=pattern.replace(/^\.?\//,'').split(/(\*\*\/|\*\*|\*|\?)/).map(part=>({'**/':'(?:.*/)?','**':'.*','*':'[^/]*','?':'[^/]'})[part]??escaped(part)).join('');
  const regex=new RegExp('^'+source+'$','s');
  return path=>regex.test(path);
}
export const policyLine=item=>JSON.stringify({path:item.scope||item.path,type:item.type,reason:'Why this project needs it'});

// files: [{path, commit, buffer, before: [buffers], place?}], one entry per file
// version that a push would publish. place replaces the path for commit
// messages and text on GitHub. A policy matches that text by its scope, if any.
// values, a Map, receives the values behind each finding key. Keep it in memory.
// known(values) returns the values that are already in the published files.
export async function inspectFiles(files,{people=[],emails=[],policy=parsePolicy(''),known=async()=>new Set(),scan=scanSecrets,label,onWait,values}={}){
  const raw=[],texts=[];
  const add=(file,found)=>raw.push({file,...found});
  const mails=new Set(emails.map(email=>email.toLowerCase()));
  for(const file of files){
    const {path='',buffer}=file;
    if(buffer===null){add(file,{type:'file',title:'File too large to check',value:file.id});continue;}
    const {text,binary}=readText(buffer),before=file.before.map(old=>readText(old).text),fresh=value=>!before.some(old=>old.includes(value));
    if(ownSettings(path))add(file,{type:'policy',title:file.deleted?'Deletes a file with settings of BranchValet':path!==POLICY?'Changes the settings of BranchValet for everyone after the merge':parsePolicy(text).problems[0]||'Changes which personal data is allowed after the merge',value:text||'(empty)'});
    const key=keyFile(buffer);
    if(key)add(file,{type:key[0],title:key[1],value:buffer.toString('base64')});
    else if(ENV_FILE.test(path)&&/^\s*(?:export\s+)?\w+\s*=\s*\S/m.test(text))add(file,{type:'credential',title:'Environment file with values',value:text});
    else if(NEW_ONLY.test(path)&&!before.length)add(file,{type:'image',title:'New image: check what it shows',value:file.id});
    else if(OPAQUE.test(path))add(file,{type:'file',title:'Document, database or archive: contents are not checked',value:file.id});
    // Pixels and compressed data only produce accidental matches.
    const found=detect(text,{people:binary?[]:people}).filter(item=>!binary||TYPES[item.type].strict);
    for(const item of found)if(fresh(item.value))add(file,{...item,title:item.type==='email'&&mails.has(item.value.toLowerCase())?'Email address of a collaborator':item.title,text});
    texts.push({path,text,file,fresh});
  }
  const leaks=await scan(texts.filter(item=>item.text.trim()),{label,onWait});
  const scanned=texts.filter(item=>item.text.trim());
  for(const leak of leaks){
    const {text,file,fresh}=scanned[leak.file];
    // This rule also matches code that only names a key header.
    if(leak.rule==='private-key'&&!/[A-Za-z0-9+/]{40}/.test(leak.value))continue;
    // Encoded secrets are reported decoded. The line identifies them instead.
    const start=lineStart(text,leak.line),inText=text.includes(leak.value);
    const value=inText?leak.value:text.slice(start,(text.indexOf('\n',start)+1||text.length+1)-1);
    if(!value||!fresh(value))continue;
    const at=inText?text.indexOf(leak.value,start):start,index=at<0?text.indexOf(value):at;
    const covered=raw.some(item=>item.file===file&&TYPES[item.type].strict&&item.index!==undefined&&(item.value.includes(value)||(item.type==='private-key'&&/private-key/.test(leak.rule)&&Math.abs(item.index-index)<200)));
    if(!covered)add(file,{type:'credential',title:'Token or password ('+leak.rule.replaceAll('-',' ')+')',value,index,text});
  }
  const candidates=raw.filter(item=>!TYPES[item.type].strict&&!unread(item)).map(item=>item.value);
  const strictValues=raw.filter(item=>TYPES[item.type].strict&&item.index!==undefined).map(longestLine);
  const published=await known([...new Set([...candidates,...strictValues])]);
  const items=new Map();
  for(const item of raw){
    const {file,type,title,value,index,text}=item,rule=TYPES[type],path=file.path;
    if(!rule.strict&&published.has(value))continue;
    if(!rule.strict&&policy.allow.some(entry=>(entry.types.includes(type)||type==='image'&&entry.types.includes('file'))&&(entry.scope?entry.scope===file.scope:path&&entry.test(path))))continue;
    // Images were files before. What was accepted then still counts.
    const key=digest(type==='image'?'file':type,file.place||path,plainValue(value));
    values?.set(key,(values.get(key)||new Set()).add(value));
    if(items.has(key)){items.get(key).count++;continue;}
    const line=index===undefined?undefined:text.slice(0,index).split('\n').length;
    items.set(key,{key,hash:valueHash(value),type,title,path:clean(file.place||path),allowable:Boolean(path||file.scope)&&!rule.strict,...(file.scope?{scope:file.scope}:{}),commit:file.commit,line,count:1,preview:unread(item)||type==='policy'?'':preview(item),
      published:Boolean(rule.strict&&index!==undefined&&published.has(longestLine(item))),
      context:index===undefined?undefined:contextLine(text,index,raw.filter(other=>other.file===file))});
  }
  return [...items.values()].sort((a,b)=>rank(a)-rank(b));
}
const ORDER=['private-key','credential','public-key','policy'];
const rank=item=>{const at=ORDER.indexOf(item.type);return at>=0?at:TYPES[item.type].low?6:5;};
const lineStart=(text,line)=>{let at=0;for(let i=1;i<line;i++){const next=text.indexOf('\n',at);if(next<0)break;at=next+1;}return at;};
// Identifies a key by one of its lines, since searches work line by line.
const longestLine=({value})=>value.split(/\r?\n|\\n/).reduce((a,b)=>b.length>a.length?b:a,'');
// The line around a finding, with every value found in that file masked.
function contextLine(text,index,found){
  const from=text.lastIndexOf('\n',index-1)+1,to=text.indexOf('\n',index);
  let line=text.slice(from,to<0?undefined:to);
  for(const value of found.flatMap(item=>item.value.split(/\r?\n/)).filter(part=>part.trim().length>2).sort((a,b)=>b.length-a.length))line=line.replaceAll(value,'•••');
  return clean(line).replace(/\s+/g,' ').trim().slice(0,160);
}

export const describe=item=>[TYPES[item.type]?.label||item.type,item.title===TYPES[item.type]?.label?'':item.title,item.path+(item.line?':'+item.line:''),item.commit?'commit '+item.commit.slice(0,10):'',item.preview].filter(Boolean).join(' · ');
export const summary=items=>{
  const counts=new Map();
  for(const item of items)counts.set(TYPES[item.type].label,(counts.get(TYPES[item.type].label)||0)+1);
  return [...counts].map(([name,n])=>n+' × '+name.toLowerCase()).join(', ');
};

// Masks keys, credentials and values the owner accepted before text goes to a
// model or into a log. Line breaks and diff markers stay in place.
const hide=value=>value.split('\n').map((line,i)=>(i?/^[+\- ]/.exec(line)?.[0]||'':'')+'[masked]').join('\n');
const TOKENS=[/[^\s"'`,;()<>[\]{}|]{6,}/g,/[\w.+/=@%-]{6,}/g,/[\w+/=-]{6,}/g,/[\w-]{6,}/g,/[^\s"'`=:]{6,}/g];
export function redact(value,accepted=[]){
  let text=String(value);
  const hashes=new Set(accepted);
  for(const item of detect(text).reverse())if(['private-key','public-key','credential'].includes(item.type)||(hashes.size&&hashes.has(valueHash(item.value))))
    text=text.slice(0,item.index)+hide(item.value)+text.slice(item.index+item.value.length);
  if(hashes.size){
    const checked=new Map(),match=token=>{if(!checked.has(token))checked.set(token,hashes.has(valueHash(token)));return checked.get(token);};
    for(const pattern of TOKENS)text=text.replace(pattern,token=>match(token)?'[masked]':token);
  }
  return text;
}
// Masks the diff of one file version before the owner sees it. text is that version.
// hidden: hashes of the values to mask. places: [{line, context}], the lines of
// findings to mask and their masked form, for a value that cannot be found again.
export function maskDiff(diff,{text,people=[],hidden=[],places=[]}){
  const raw=String(diff),hashes=new Set(hidden);
  const values=detect(text,{people}).map(item=>item.value).filter(value=>hashes.has(valueHash(value)));
  let masked=raw;
  for(const part of new Set(values.flatMap(value=>value.split(/\r?\n/)).filter(part=>part.trim().length>2).sort((a,b)=>b.length-a.length)))
    masked=masked.replaceAll(part,'[masked]');
  masked=redact(masked,hidden);
  const contexts=new Map(places.map(({line,context})=>[line,context])),before=raw.split('\n');
  let number=0;
  // Masking never adds or removes a line, so both texts match line by line.
  return masked.split('\n').map((line,i)=>{
    const hunk=/^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line);
    if(hunk){number=Number(hunk[1]);return line;}
    if(!number||!/^[+ ]/.test(line))return line;
    const context=contexts.get(number++);
    return context!==undefined&&line===before[i]?line[0]+context:line;
  }).join('\n');
}
export const acceptedHashes=state=>Object.values(state.acceptedPrivacy||{});
