#!/usr/bin/env python3
"""A media player for tests: MPRIS on the session bus, playing nothing.

Usage: media_player.py LOG

Its bus name is org.mpris.MediaPlayer2.webdetest ("Test Player"). It starts
Playing "First Song"; PlayPause, Play, Pause and Stop change its status, Next
and Previous the track ("Second Song", "Third Song"). Every call is appended
to LOG ("PlayPause", "Next", "SetPosition <µs>"...).

Needs dbus-next (in the dev shell).
"""

import asyncio
import sys

from dbus_next import PropertyAccess, Variant
from dbus_next.aio import MessageBus
from dbus_next.service import ServiceInterface, dbus_property, method

LOG = open(sys.argv[1], "a", buffering=1)
TRACKS = ["First Song", "Second Song", "Third Song"]
LENGTH_US = 200_000_000


def log(*a):
    print(*a, file=LOG)


class Root(ServiceInterface):
    def __init__(self):
        super().__init__("org.mpris.MediaPlayer2")

    @dbus_property(access=PropertyAccess.READ)
    def Identity(self) -> "s":
        return "Test Player"

    @dbus_property(access=PropertyAccess.READ)
    def DesktopEntry(self) -> "s":
        return "webdetest"

    @method()
    def Raise(self):
        log("Raise")


class Player(ServiceInterface):
    def __init__(self):
        super().__init__("org.mpris.MediaPlayer2.Player")
        self.status = "Playing"
        self.track = 0
        self.pos = 5_000_000

    def metadata(self):
        return {
            "mpris:trackid": Variant("o", f"/test/track/{self.track}"),
            "xesam:title": Variant("s", TRACKS[self.track % len(TRACKS)]),
            "xesam:artist": Variant("as", ["Tester"]),
            "mpris:length": Variant("x", LENGTH_US),
        }

    def set_status(self, status, why):
        log(why)
        self.status = status
        self.emit_properties_changed({"PlaybackStatus": status})

    @method()
    def PlayPause(self):
        self.set_status("Paused" if self.status == "Playing" else "Playing", "PlayPause")

    @method()
    def Play(self):
        self.set_status("Playing", "Play")

    @method()
    def Pause(self):
        self.set_status("Paused", "Pause")

    @method()
    def Stop(self):
        self.set_status("Stopped", "Stop")

    @method()
    def Next(self):
        log("Next")
        self.track += 1
        self.emit_properties_changed({"Metadata": self.metadata()})

    @method()
    def Previous(self):
        log("Previous")
        self.track = max(0, self.track - 1)
        self.emit_properties_changed({"Metadata": self.metadata()})

    @method()
    def SetPosition(self, track: "o", pos: "x"):
        log("SetPosition", pos)
        self.pos = pos

    @dbus_property(access=PropertyAccess.READ)
    def PlaybackStatus(self) -> "s":
        return self.status

    @dbus_property(access=PropertyAccess.READ)
    def Metadata(self) -> "a{sv}":
        return self.metadata()

    @dbus_property(access=PropertyAccess.READ)
    def Position(self) -> "x":
        return self.pos

    @dbus_property(access=PropertyAccess.READ)
    def Rate(self) -> "d":
        return 1.0

    @dbus_property(access=PropertyAccess.READ)
    def CanPlay(self) -> "b":
        return True

    @dbus_property(access=PropertyAccess.READ)
    def CanPause(self) -> "b":
        return True

    @dbus_property(access=PropertyAccess.READ)
    def CanGoNext(self) -> "b":
        return True

    @dbus_property(access=PropertyAccess.READ)
    def CanGoPrevious(self) -> "b":
        return True

    @dbus_property(access=PropertyAccess.READ)
    def CanSeek(self) -> "b":
        return True

    @dbus_property(access=PropertyAccess.READ)
    def CanControl(self) -> "b":
        return True


async def main():
    bus = await MessageBus().connect()
    bus.export("/org/mpris/MediaPlayer2", Root())
    bus.export("/org/mpris/MediaPlayer2", Player())
    await bus.request_name("org.mpris.MediaPlayer2.webdetest")
    log("ready")
    await asyncio.Future()


asyncio.run(main())
