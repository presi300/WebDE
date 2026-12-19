"""Asks WebDE's portal backend what the camera portal asks it:
`access.py APP_ID`. Prints "allowed", "refused" or "unanswered"."""

import asyncio
import sys

from dbus_next import Message, Variant
from dbus_next.aio import MessageBus


async def main():
    bus = await MessageBus().connect()
    reply = await bus.call(Message(
        destination="org.freedesktop.impl.portal.desktop.webde", path="/org/freedesktop/portal/desktop",
        interface="org.freedesktop.impl.portal.Access", member="AccessDialog", signature="osssssa{sv}",
        body=["/org/freedesktop/portal/desktop/request/test/1", sys.argv[1], "", "Allow the Camera?", "", "", {"icon": Variant("s", "camera-web-symbolic")}]))
    print("unanswered" if reply.error_name else "refused" if reply.body[0] else "allowed", flush=True)


asyncio.run(main())
