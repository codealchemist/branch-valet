"""Give the host exclusive terminal input for discussion shortcuts.

Usage: discussion-terminal.py COMMAND [ARGS...]

Ctrl+\\ asks the host to show shared images. The host receives one command
per line on fd 3 and writes one byte to fd 4 when the terminal can be returned.
Output goes straight to /dev/tty, like the host's image viewer, so both reach
the screen in order even when the caller relays stdout through a pipe.
"""
import errno
import fcntl
import os
import pty
import re
import select
import signal
import sys
import termios
import tty

# The plain control byte, plus the CSI u form sent when a CLI enables
# enhanced keyboard reporting.
SHORTCUTS = {b'\x1c': 'images', b'\x1b[92;5u': 'images'}
ALT_SCREEN = re.compile(rb'\x1b\[\?(?:1049|1047|47)([hl])')


def main():
    args = sys.argv[1:]
    out = os.open('/dev/tty', os.O_WRONLY)
    saved = termios.tcgetattr(0)
    pid, master = pty.fork()
    if pid == 0:
        os.close(3)
        os.close(4)
        os.execvp(args[0], args)

    def resize(*_):
        size = fcntl.ioctl(0, termios.TIOCGWINSZ, bytes(8))
        fcntl.ioctl(master, termios.TIOCSWINSZ, size)

    signal.signal(signal.SIGWINCH, resize)
    resize()
    alternate = False
    tail = b''
    try:
        tty.setraw(0)
        while True:
            reads, _, _ = select.select([0, master], [], [])
            if master in reads:
                try:
                    data = os.read(master, 65536)
                except OSError as exc:
                    if exc.errno != errno.EIO:
                        raise
                    break
                if not data:
                    break
                modes = ALT_SCREEN.findall(tail + data)
                if modes:
                    alternate = modes[-1] == b'h'
                tail = data[-12:]
                os.write(out, data)
            if 0 in reads:
                data = os.read(0, 4096)
                if not data:
                    break
                command = SHORTCUTS.get(data)
                if command:
                    termios.tcsetattr(0, termios.TCSAFLUSH, saved)
                    os.write(out, (b'\x1b[?1049l' if alternate else b'') + b'\x1b[0m\x1b[?25h\r\n')
                    os.write(3, command.encode() + b'\n')
                    if not os.read(4, 1):
                        break
                    tty.setraw(0)
                    if alternate:
                        os.write(out, b'\x1b[?1049h')
                    os.kill(pid, signal.SIGWINCH)
                else:
                    os.write(master, data)
    finally:
        termios.tcsetattr(0, termios.TCSAFLUSH, saved)
        os.close(master)
    return os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1])


if __name__ == '__main__':
    sys.exit(main())
