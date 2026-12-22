"""Give the host exclusive terminal input for the publish shortcut."""
import errno
import fcntl
import os
import pty
import select
import signal
import sys
import termios
import tty


def main():
    saved = termios.tcgetattr(0)
    pid, master = pty.fork()
    if pid == 0:
        os.close(3)
        os.close(4)
        os.execvp(sys.argv[1], sys.argv[1:])

    def resize(*_):
        size = fcntl.ioctl(0, termios.TIOCGWINSZ, bytes(8))
        fcntl.ioctl(master, termios.TIOCSWINSZ, size)

    signal.signal(signal.SIGWINCH, resize)
    resize()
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
                os.write(1, data)
            if 0 in reads:
                data = os.read(0, 4096)
                if not data:
                    break
                if data == b'\x1d':  # Ctrl+] on the host keyboard
                    termios.tcsetattr(0, termios.TCSAFLUSH, saved)
                    os.write(1, b'\x1b[?1049l\x1b[0m\x1b[?25h\r\n')
                    os.write(3, b'publish\n')
                    if not os.read(4, 1):
                        break
                    tty.setraw(0)
                    os.write(1, b'\x1b[?1049h')
                    os.kill(pid, signal.SIGWINCH)
                else:
                    os.write(master, data)
    finally:
        termios.tcsetattr(0, termios.TCSAFLUSH, saved)
        os.close(master)
    return os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1])


if __name__ == '__main__':
    sys.exit(main())
