#!/usr/bin/env python3
"""An app with global shortcuts, for tests: the GlobalShortcuts portal, called
through xdg-desktop-portal on the session bus (as apps do).

Usage: shortcut_app.py APP_ID LOG   (APP_ID: an installed app's, as the
portal checks)

It registers as APP_ID (the host app registry), creates a shortcuts session
and binds two shortcuts: "talk" ("Push to talk", suggesting CTRL+ALT+t) and
"mute" ("Mute the microphone", suggesting CTRL+ALT+m). Then it waits. LOG
gets a line for each thing that happens:

    bound talk=<how the keys read> mute=<...>   (or: refused <response code>)
    activated talk / deactivated talk
    changed talk=<...> mute=<...>
    error <text>

Needs dbus-next (in the dev shell).
"""

import asyncio
import sys

from dbus_next import Message, MessageType, Variant
from dbus_next.aio import MessageBus

DEST = "org.freedesktop.portal.Desktop"
PATH = "/org/freedesktop/portal/desktop"
IFACE = "org.freedesktop.portal.GlobalShortcuts"
APP_ID, LOG = sys.argv[1], open(sys.argv[2], "a", buffering=1)


def log(*a):
    print(*a, file=LOG)


def keys(shortcuts):
    return " ".join(f"{sid}={props['trigger_description'].value}" for sid, props in shortcuts)


async def main():
    bus = await MessageBus().connect()
    sender = bus.unique_name[1:].replace(".", "_")
    responses = {}

    def on_message(m):
        if m.message_type != MessageType.SIGNAL:
            return
        if m.member == "Response" and m.path in responses:
            responses.pop(m.path).set_result(m.body)
        elif m.interface == IFACE and m.member == "Activated":
            log("activated", m.body[1])
        elif m.interface == IFACE and m.member == "Deactivated":
            log("deactivated", m.body[1])
        elif m.interface == IFACE and m.member == "ShortcutsChanged":
            log("changed", keys(m.body[1]))

    bus.add_message_handler(on_message)
    for rule in ("type='signal',interface='org.freedesktop.portal.Request',member='Response'", f"type='signal',interface='{IFACE}'"):
        await bus.call(Message(destination="org.freedesktop.DBus", path="/org/freedesktop/DBus", interface="org.freedesktop.DBus",
                               member="AddMatch", signature="s", body=[rule]))

    async def call(member, signature, body, token):
        path = f"/org/freedesktop/portal/desktop/request/{sender}/{token}"
        done = asyncio.get_running_loop().create_future()
        responses[path] = done
        reply = await bus.call(Message(destination=DEST, path=PATH, interface=IFACE, member=member, signature=signature, body=body))
        if reply.message_type == MessageType.ERROR:
            raise RuntimeError(f"{member}: {reply.error_name} {reply.body}")
        return await done

    reply = await bus.call(Message(destination=DEST, path=PATH, interface="org.freedesktop.host.portal.Registry", member="Register",
                                   signature="sa{sv}", body=[APP_ID, {}]))
    if reply.message_type == MessageType.ERROR:
        raise RuntimeError(f"Register: {reply.error_name} {reply.body}")
    code, results = await call("CreateSession", "a{sv}", [{"handle_token": Variant("s", "c1"), "session_handle_token": Variant("s", "s1")}], "c1")
    if code != 0:
        raise RuntimeError(f"CreateSession: {code}")
    session = results["session_handle"].value
    wanted = [
        ["talk", {"description": Variant("s", "Push to talk"), "preferred_trigger": Variant("s", "CTRL+ALT+t")}],
        ["mute", {"description": Variant("s", "Mute the microphone"), "preferred_trigger": Variant("s", "CTRL+ALT+m")}],
    ]
    code, results = await call("BindShortcuts", "oa(sa{sv})sa{sv}", [session, wanted, "", {"handle_token": Variant("s", "b1")}], "b1")
    if code != 0:
        log("refused", code)
    else:
        log("bound", keys(results["shortcuts"].value))
    await asyncio.get_running_loop().create_future()


try:
    asyncio.run(main())
except Exception as e:  # noqa: BLE001 (the test reads the log)
    log("error", e)
    raise
