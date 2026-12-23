#!/usr/bin/env python3
"""Stands in for curl and npm where WebDE installs agent programs
(src/server/chat/install.rs), so that tests load nothing over the network.
Tests put it on the PATH by those names.

As curl, it gives the file in $STAND_IN_FILES that's called like the address's
last part; "slow" in its name: a bit at a time, until it's stopped. As npm, it
"installs" a program called like the package that's the stand-in agent.
"""

import os
import sys
import time

files, args = os.environ["STAND_IN_FILES"], sys.argv[1:]
with open(f"{files}/log", "a") as f:
    f.write(" ".join([os.path.basename(sys.argv[0]), *args]) + "\n")

if os.path.basename(sys.argv[0]) == "npm":
    package = args[-1].rpartition("/")[2].partition("@")[0]
    folder = f"{args[args.index('--prefix') + 1]}/node_modules/.bin"
    os.makedirs(folder)
    with open(f"{files}/agent") as f, open(f"{folder}/{package}", "w") as to:
        to.write(f.read())
    os.chmod(f"{folder}/{package}", 0o755)
    sys.exit()

path = f"{files}/{args[-1].rpartition('/')[2]}"
if not os.path.exists(path):
    sys.exit("curl: (22) The requested URL returned error: 404")
if "--head" in args:
    print(f"HTTP/2 302\ncontent-length: 0\n\nHTTP/2 200\nContent-Length: {os.path.getsize(path)}\n")
    sys.exit()
to = open(args[args.index("--output") + 1], "wb") if "--output" in args else sys.stdout.buffer
with open(path, "rb") as f:
    data = f.read()
if "slow" in path:
    to.write(data[:100])
    to.flush()
    time.sleep(600)
to.write(data)
