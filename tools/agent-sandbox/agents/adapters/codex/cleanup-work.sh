for kind in work review; do
  workdir="$root/issue-$issue_number-$kind"
  [ -d "$workdir" ] || continue
  ids=$(node -e 'const fs=require("node:fs"),path=require("node:path"),root="/home/agent/.codex/sessions",cwd=process.argv[1],ids=new Set();function walk(p){if(!fs.existsSync(p))return;for(const e of fs.readdirSync(p,{withFileTypes:true})){const f=path.join(p,e.name);if(e.isDirectory())walk(f);else if(e.isFile()&&e.name.endsWith(".jsonl")){try{const first=fs.readFileSync(f,"utf8").split(/\r?\n/,1)[0],x=JSON.parse(first);if(x.type==="session_meta"&&x.payload?.cwd===cwd&&x.payload?.id)ids.add(x.payload.id);}catch{}}}}walk(root);process.stdout.write([...ids].join("\n"))' "$workdir")
  printf '%s\n' "$ids" | while IFS= read -r id; do [ -n "$id" ] && codex delete "$id" --force >/dev/null 2>&1 || true; done
done
