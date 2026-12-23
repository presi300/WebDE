#!/usr/bin/env python3
"""A tray icon for tests: a StatusNotifierItem with a dbusmenu menu.

Usage: tray_item.py LOG

It registers with the session's StatusNotifierWatcher and appends a line to
LOG for everything asked of it ("registered", "token TOKEN", "Activate x y", "ContextMenu x
y", "Scroll delta orientation", "AboutToShow id", "Event id kind"). Its id is
`webde-test-tray`, its title `Test Tray`; its menu has "Hello" (id 1), a
separator, a checked item (3), a hidden one (6) and a submenu (4) holding
"Inner item" (5).

Needs dbus-next (in the dev shell).
"""

import asyncio
import os
import sys

from dbus_next import PropertyAccess, Variant
from dbus_next.aio import MessageBus
from dbus_next.service import ServiceInterface, dbus_property, method, signal

LOG = open(sys.argv[1], "a", buffering=1)


def log(*a):
    print(*a, file=LOG)


class Item(ServiceInterface):
    def __init__(self):
        super().__init__("org.kde.StatusNotifierItem")

    @dbus_property(access=PropertyAccess.READ)
    def Category(self) -> "s":
        return "ApplicationStatus"

    @dbus_property(access=PropertyAccess.READ)
    def Id(self) -> "s":
        return "webde-test-tray"

    @dbus_property(access=PropertyAccess.READ)
    def Title(self) -> "s":
        return "Test Tray"

    @dbus_property(access=PropertyAccess.READ)
    def Status(self) -> "s":
        return "Active"

    @dbus_property(access=PropertyAccess.READ)
    def IconName(self) -> "s":
        return ""

    @dbus_property(access=PropertyAccess.READ)
    def IconPixmap(self) -> "a(iiay)":
        # 16×16, four coloured quarters (ARGB, as the spec has it).
        w = h = 16
        px = bytearray()
        for y in range(h):
            for x in range(w):
                px += bytes([255, 255 if x < 8 else 0, 0 if x < 8 else 128, 255 if y < 8 else 0])
        return [[w, h, bytes(px)]]

    @dbus_property(access=PropertyAccess.READ)
    def ToolTip(self) -> "(sa(iiay)ss)":
        return ["", [], "Test Tray", "a <b>test</b> item"]

    @dbus_property(access=PropertyAccess.READ)
    def ItemIsMenu(self) -> "b":
        return False

    @dbus_property(access=PropertyAccess.READ)
    def Menu(self) -> "o":
        return "/MenuBar"

    @method()
    def ProvideXdgActivationToken(self, token: "s"):
        log("token", token)

    @method()
    def Activate(self, x: "i", y: "i"):
        log("Activate", x, y)

    @method()
    def SecondaryActivate(self, x: "i", y: "i"):
        log("SecondaryActivate", x, y)

    @method()
    def ContextMenu(self, x: "i", y: "i"):
        log("ContextMenu", x, y)

    @method()
    def Scroll(self, delta: "i", orientation: "s"):
        log("Scroll", delta, orientation)

    @signal()
    def NewIcon(self) -> None:
        return None


def node(i, props, children=()):
    return Variant("(ia{sv}av)", [i, props, list(children)])


class Menu(ServiceInterface):
    def __init__(self):
        super().__init__("com.canonical.dbusmenu")

    @method()
    def GetLayout(self, parent: "i", depth: "i", names: "as") -> "u(ia{sv}av)":
        sub = node(4, {"label": Variant("s", "_Sub"), "children-display": Variant("s", "submenu")},
                   [node(5, {"label": Variant("s", "Inner item")})])
        return [1, [0, {"children-display": Variant("s", "submenu")}, [
            node(1, {"label": Variant("s", "_Hello")}),
            node(2, {"type": Variant("s", "separator")}),
            node(3, {"label": Variant("s", "Checked"), "toggle-type": Variant("s", "checkmark"), "toggle-state": Variant("i", 1)}),
            node(6, {"label": Variant("s", "Hidden"), "visible": Variant("b", False)}),
            sub,
        ]]]

    @method()
    def AboutToShow(self, id: "i") -> "b":
        log("AboutToShow", id)
        return False

    @method()
    def Event(self, id: "i", event: "s", data: "v", ts: "u"):
        log("Event", id, event)

    @dbus_property(access=PropertyAccess.READ)
    def Version(self) -> "u":
        return 3


async def main():
    bus = await MessageBus().connect()
    bus.export("/StatusNotifierItem", Item())
    bus.export("/MenuBar", Menu())
    name = f"org.kde.StatusNotifierItem-{os.getpid()}-1"
    await bus.request_name(name)
    intro = await bus.introspect("org.kde.StatusNotifierWatcher", "/StatusNotifierWatcher")
    watcher = bus.get_proxy_object("org.kde.StatusNotifierWatcher", "/StatusNotifierWatcher", intro).get_interface("org.kde.StatusNotifierWatcher")
    await watcher.call_register_status_notifier_item(name)
    log("registered", name)
    await asyncio.Event().wait()


asyncio.run(main())
