// Stands in for the Gitleaks container: "docker run" with the arguments of
// secretArgs(). Reads the mounted copies and reports GitHub-style tokens.
import {readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';

const args=process.argv.slice(2),mount=args[args.indexOf('--mount')+1],dir=/src=([^,]+)/.exec(mount)[1];
const report=readdirSync(dir).flatMap(name=>readFileSync(join(dir,name),'utf8').split('\n').flatMap((line,i)=>
  [...line.matchAll(/ghp_[A-Za-z0-9]{36}/g)].map(match=>({RuleID:'github-pat',StartLine:i+1,Secret:match[0],File:'/input/'+name}))));
process.stdout.write(JSON.stringify(report));
process.exitCode=report.length?9:0;
