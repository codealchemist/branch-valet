"""Offline smoke test in the Blender image, with a game checkout at /game."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parents[1]
relay = subprocess.Popen([sys.executable, '-I', root/'tools/agent-sandbox/container/blender-relay.py'],
                         stdin=subprocess.PIPE, stdout=subprocess.PIPE)
try:
    import time
    for _ in range(100):
        if '@dispatcher-blender' in Path('/proc/net/unix').read_text():
            break
        time.sleep(.02)
    with tempfile.TemporaryDirectory() as tmp:
        def run(*args, fail=False, corrupt=False):
            client = subprocess.Popen(['/usr/local/bin/blender-job', *args], cwd=tmp)
            import select
            assert select.select([relay.stdout], [], [], 5)[0], 'client failed to submit'
            request = relay.stdout.readline()
            assert request
            result = subprocess.check_output([sys.executable, '-I', root/'src/blender-worker.py'], input=request)
            if corrupt:
                reply = json.loads(result)
                reply['files']['robot.glb'] = 'YmFk'
                result = json.dumps(reply).encode() + b'\n'
            relay.stdin.write(result)
            relay.stdin.flush()
            assert (client.wait(timeout=10) != 0) == fail

        script = '/game/art/robot.py'
        run('--check', script)
        assert not (Path(tmp)/'art/out').exists()
        bad = Path(tmp)/'broken.py'
        bad.write_text("raise ValueError('expected failure')")
        run('--check', str(bad), fail=True)
        run(script, corrupt=True, fail=True)
        run(script, '--pull', 'models')
        assert (Path(tmp)/'models/robot.glb').read_bytes()[:4] == b'glTF'
        run(script, '--pull', 'models', fail=True)
        print('Blender smoke test passed')
finally:
    relay.stdin.close()
    relay.wait(timeout=5)
