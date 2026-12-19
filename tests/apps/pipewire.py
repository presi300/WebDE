"""A PipeWire of a test's own, with no devices: `pipewire.py FOLDER`.

Its sockets are FOLDER/pipewire-0 (PIPEWIRE_REMOTE takes the path) and, for
sound, FOLDER/pulse/native (PULSE_SERVER=unix:PATH). It prints "ready" once it answers, and ends when it's told to or its starter is gone.
The user's own never sees a test's camera.
"""

import os
import signal
import subprocess
import sys
import time

folder = os.path.abspath(sys.argv[1])
config = f"{folder}/config"
os.makedirs(f"{config}/wireplumber/wireplumber.conf.d", exist_ok=True)
os.chmod(folder, 0o700)
with open(f"{config}/wireplumber/wireplumber.conf.d/no-hardware.conf", "w") as f:
    f.write("wireplumber.profiles = { main = { hardware.audio = disabled, hardware.bluetooth = disabled, hardware.video-capture = disabled } }\n")
env = {k: v for k, v in os.environ.items() if not k.startswith(("PIPEWIRE_", "PULSE_", "DISPLAY", "WAYLAND_"))}
env |= {
    "XDG_RUNTIME_DIR": folder, "XDG_CONFIG_HOME": config, "XDG_STATE_HOME": f"{folder}/state",
    # No bus: it would reserve devices, or look for them, on the user's.
    "DBUS_SESSION_BUS_ADDRESS": "unix:path=/nonexistent", "DBUS_SYSTEM_BUS_ADDRESS": "unix:path=/nonexistent",
}
log = open(f"{folder}/log", "wb")
running = []


def end(*_):
    for p in reversed(running):
        p.terminate()
    sys.exit(0)


signal.signal(signal.SIGTERM, end)
signal.signal(signal.SIGINT, end)
for program, socket in (("pipewire", "pipewire-0"), ("wireplumber", None), ("pipewire-pulse", "pulse/native")):
    running.append(subprocess.Popen([program], env=env, stdout=log, stderr=log, stdin=subprocess.DEVNULL))
    while socket and not os.path.exists(f"{folder}/{socket}"):
        if running[-1].poll() is not None:
            sys.exit(f"{program} didn't start")
        time.sleep(0.02)
print("ready", flush=True)
# Its starter holds the other end.
sys.stdin.read()
end()
