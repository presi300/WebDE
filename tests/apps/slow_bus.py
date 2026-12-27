#!/usr/bin/env python3
"""A dbus-daemon that starts slowly, for tests: its socket's file is there well before anything
listens on it. Tests put it on the PATH as `dbus-daemon`; $REAL_DBUS_DAEMON is the one it then
becomes.
"""

import os
import socket
import sys
import time

PAUSE = 0.5

[path] = [arg.partition("unix:path=")[2] for arg in sys.argv if arg.startswith("--address=")]
early = socket.socket(socket.AF_UNIX)
early.bind(path)
time.sleep(PAUSE)
os.unlink(path)
os.execv(os.environ["REAL_DBUS_DAEMON"], sys.argv)
