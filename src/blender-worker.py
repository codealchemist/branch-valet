"""Runs inside a fresh offline Blender container. Only stdin/stdout cross the boundary."""
import base64
import json
from pathlib import Path
import subprocess
import sys

job = json.load(sys.stdin)
Path('/tmp/job.json').write_text(json.dumps(job))
bootstrap = """
import json
with open('/tmp/job.json') as source:
    job = json.load(source)
ARG, CHECK, VERBOSE = job['arg'], job['check'], job['verbose']
exec(compile(job['library'], 'lib_blender.py', 'exec'))
exec(compile(job['script'], job['name'], 'exec'))
"""
with open('/tmp/report', 'w+') as log:
    run = subprocess.run(['/opt/blender/blender', '--background', '--factory-startup',
                          '--python-exit-code', '1', '--python-expr', bootstrap],
                         stdout=log, stderr=subprocess.STDOUT)
    log.seek(max(0, log.tell() - 65536))
    report = log.buffer.read(65536).decode(errors='replace')
files = {}
if not run.returncode and not job['check']:
    remaining = 32 * 1024 * 1024
    for path in Path('/home/blender/work/export').iterdir():
        if path.suffix not in ('.glb', '.png') or path.is_symlink() or not path.is_file():
            continue
        remaining -= path.stat().st_size
        if remaining < 0 or len(files) >= 200:
            sys.exit('Blender output exceeds 32 MiB or 200 files')
        files[path.name] = base64.b64encode(path.read_bytes()).decode()
print(json.dumps(dict(ok=run.returncode == 0, report=report, files=files)))
