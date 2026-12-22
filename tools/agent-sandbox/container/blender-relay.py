"""One local socket per agent network namespace. Forward one request at a time."""
import select
import socket
import sys

with socket.socket(socket.AF_UNIX) as server:
    server.bind('\0dispatcher-blender')
    server.listen(4)
    while True:
        ready, _, _ = select.select([server, sys.stdin], [], [])
        if sys.stdin in ready:
            break  # dispatcher disconnected
        client, _ = server.accept()
        with client:
            try:
                client.settimeout(10)
                line = client.makefile('rb').readline((1 << 20) + 1)
                if not line.endswith(b'\n'):
                    continue
                sys.stdout.buffer.write(line)
                sys.stdout.buffer.flush()
                reply = sys.stdin.buffer.readline(48 << 20)
                if not reply:
                    break
                client.sendall(reply)
            except OSError:
                continue
