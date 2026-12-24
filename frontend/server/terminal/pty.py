"""Run a fixed broker-provided command in a real TTY. JSON input and raw output."""
import errno
import fcntl
import json
import os
import pty
import select
import signal
import struct
import sys
import termios
import time


def resize(fd, columns, rows):
    dimensions = struct.pack("HHHH", max(4, min(200, rows)), max(20, min(400, columns)), 0, 0)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, dimensions)


def main():
    pid, master = pty.fork()
    if pid == 0:
        os.execvp(sys.argv[1], sys.argv[1:])
    resize(master, 80, 24)

    def stop(*_args):
        raise InterruptedError

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    pending = b""
    try:
        while True:
            readable, _, _ = select.select([master, 0], [], [])
            if master in readable:
                try:
                    output = os.read(master, 16_384)
                except OSError as error:
                    if error.errno == errno.EIO:
                        break
                    raise
                if not output:
                    break
                sys.stdout.buffer.write(output)
                sys.stdout.buffer.flush()
            if 0 in readable:
                chunk = os.read(0, 16_384)
                if not chunk:
                    break
                pending += chunk
                while b"\n" in pending:
                    raw, pending = pending.split(b"\n", 1)
                    message = json.loads(raw)
                    if message["type"] == "input":
                        data = memoryview(message["data"].encode("utf-8", errors="replace"))
                        while data:
                            data = data[os.write(master, data):]
                    elif message["type"] == "resize":
                        resize(master, message["cols"], message["rows"])
                if len(pending) > 65_536:
                    break
    except (InterruptedError, BrokenPipeError):
        pass
    finally:
        os.close(master)
        result_pid, status = os.waitpid(pid, os.WNOHANG)
        if result_pid == 0:
            try:
                os.killpg(pid, signal.SIGHUP)
            except ProcessLookupError:
                pass
            deadline = time.monotonic() + 2
            while result_pid == 0 and time.monotonic() < deadline:
                time.sleep(0.02)
                result_pid, status = os.waitpid(pid, os.WNOHANG)
            if result_pid == 0:
                try:
                    os.killpg(pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                _, status = os.waitpid(pid, 0)
    return os.waitstatus_to_exitcode(status)


if __name__ == "__main__":
    sys.exit(main())
