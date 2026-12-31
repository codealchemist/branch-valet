for kind in work review; do
  folder=$(node -e 'process.stdout.write("--"+process.argv[1].replace(/^\//,"").replace(/\//g,"-")+"--")' "$root/issue-$issue_number-$kind")
  rm -rf -- "/home/agent/.ollama/sessions/${folder:?}"
done
