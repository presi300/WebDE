"""An app that shares the screen: `screencast.py APP_ID FILE`.

Asks WebDE's portal backend as the ScreenCast portal does. What happens is
written to FILE.log, a line each: "refused", or "shared NODE WIDTH HEIGHT
TYPE", then "closed" when the user stops it. The pictures (BGRx) go to FILE.
It stops sharing when there's a FILE.stop.
"""

import asyncio
import os
import sys

from dbus_next import Message, MessageType, Variant
from dbus_next.aio import MessageBus

APP, FILE = sys.argv[1:]
HANDLE = "/org/freedesktop/portal/desktop/request/test/screen"
SESSION = "/org/freedesktop/portal/desktop/session/test/screen"


def say(text):
    with open(f"{FILE}.log", "a") as f:
        f.write(text + "\n")


async def main():
    bus = await MessageBus().connect()

    async def call(member, signature="", body=(), path="/org/freedesktop/portal/desktop", interface="org.freedesktop.impl.portal.ScreenCast"):
        reply = await bus.call(Message(destination="org.freedesktop.impl.portal.desktop.webde", path=path, interface=interface,
                                       member=member, signature=signature, body=list(body)))
        assert reply.message_type == MessageType.METHOD_RETURN, reply.body
        return reply.body

    closed = asyncio.Event()
    bus.add_message_handler(lambda m: closed.set() if m.member == "Closed" and m.path == SESSION else None)
    await bus.call(Message(destination="org.freedesktop.DBus", path="/org/freedesktop/DBus", interface="org.freedesktop.DBus",
                           member="AddMatch", signature="s", body=["type='signal',interface='org.freedesktop.impl.portal.Session'"]))
    assert (await call("CreateSession", "oosa{sv}", [HANDLE, SESSION, APP, {}]))[0] == 0
    assert (await call("SelectSources", "oosa{sv}", [HANDLE, SESSION, APP, {"types": Variant("u", 3), "cursor_mode": Variant("u", 2)}]))[0] == 0
    answer, results = await call("Start", "oossa{sv}", [HANDLE, SESSION, APP, "", {}])
    if answer:
        return say("refused")
    (node, props), = results["streams"].value
    say(f"shared {node} {' '.join(map(str, props['size'].value))} {props['source_type'].value}")
    reader = await asyncio.create_subprocess_exec(
        "gst-launch-1.0", "-q", "pipewiresrc", f"path={node}", "!", "video/x-raw,format=BGRx", "!", "filesink", "buffer-mode=unbuffered", f"location={FILE}")
    while not closed.is_set() and not os.path.exists(f"{FILE}.stop"):
        await asyncio.sleep(0.05)
    if closed.is_set():
        say("closed")
    else:
        await call("Close", path=SESSION, interface="org.freedesktop.impl.portal.Session")
    if reader.returncode is None:
        reader.terminate()
    await reader.wait()


asyncio.run(main())
