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

[address] = [arg.partition("=")[2] for arg in sys.argv if arg.startswith("--address=")]
if address.startswith("unix:path="):
    path = address.partition("=")[2]
    early = socket.socket(socket.AF_UNIX)
    early.bind(path)
    time.sleep(PAUSE)
    os.unlink(path)
else:
    # Where there's snap, it's an abstract one, which has no file to be there early.
    time.sleep(PAUSE)
os.execv(os.environ["REAL_DBUS_DAEMON"], sys.argv)
