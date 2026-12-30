# One folder per directory it worked in. It also holds the text of every prompt.
for kind in work review; do
  folder=$(node -e 'process.stdout.write(encodeURIComponent(process.argv[1]))' "$root/issue-$issue_number-$kind")
  rm -rf -- "/home/agent/.grok/sessions/${folder:?}"
done
