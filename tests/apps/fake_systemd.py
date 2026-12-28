#!/usr/bin/env python3
"""A stand-in for the user's systemd on D-Bus, for tests: it has
org.freedesktop.systemd1's StartTransientUnit, says at once that the job is done
(JobRemoved), and appends "start UNIT" to LOG for each.

Usage: fake_systemd.py LOG
"""

import asyncio
import sys

from dbus_next.aio import MessageBus
from dbus_next.service import ServiceInterface, method, signal

JOB = "/org/freedesktop/systemd1/job/1"


class Manager(ServiceInterface):
    def __init__(self):
        super().__init__("org.freedesktop.systemd1.Manager")

    @method()
    def StartTransientUnit(self, name: "s", mode: "s", properties: "a(sv)", aux: "a(sa(sv))") -> "o":
        with open(sys.argv[1], "a") as log:
            print("start", name, file=log)
        asyncio.get_running_loop().call_soon(self.JobRemoved, 1, JOB, name, "done")
        return JOB

    @signal()
    def JobRemoved(self, number, job, unit, result) -> "uoss":
        return [number, job, unit, result]


async def main():
    bus = await MessageBus().connect()
    bus.export("/org/freedesktop/systemd1", Manager())
    await bus.request_name("org.freedesktop.systemd1")
    print("ready", flush=True)
    await bus.wait_for_disconnect()


asyncio.run(main())
