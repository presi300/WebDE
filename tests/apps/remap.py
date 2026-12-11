#!/usr/bin/env python3
"""An X11 window that's hidden and shown again as it starts.

Usage: remap.py menu|window <ms between hiding and showing> <title> <seconds>
"menu" is an override-redirect window. Afterwards it keeps drawing until its
time is up.
"""

import ctypes
import sys
import time

import gi
gi.require_version("GdkX11", "3.0")
from gi.repository import GdkX11  # noqa: E402,F401 (it brings libX11 along)

kind, ms, title, seconds = sys.argv[1], float(sys.argv[2]), sys.argv[3], float(sys.argv[4])

x = ctypes.CDLL("libX11.so.6")
ulong, ptr = ctypes.c_ulong, ctypes.c_void_p
x.XOpenDisplay.restype = ptr
x.XDefaultRootWindow.restype = x.XCreateSimpleWindow.restype = ulong
x.XDefaultRootWindow.argtypes = x.XFlush.argtypes = [ptr]
x.XCreateSimpleWindow.argtypes = [ptr, ulong] + [ctypes.c_int] * 2 + [ctypes.c_uint] * 3 + [ulong] * 2
x.XCreateGC.restype = ptr
x.XCreateGC.argtypes = [ptr, ulong, ulong, ptr]
x.XSetForeground.argtypes = [ptr, ptr, ulong]
x.XFillRectangle.argtypes = [ptr, ulong, ptr] + [ctypes.c_int] * 2 + [ctypes.c_uint] * 2
x.XStoreName.argtypes = [ptr, ulong, ctypes.c_char_p]
x.XMapWindow.argtypes = x.XUnmapWindow.argtypes = [ptr, ulong]
x.XChangeWindowAttributes.argtypes = [ptr, ulong, ulong, ptr]


class Attributes(ctypes.Structure):
    """XSetWindowAttributes"""
    _fields_ = [("background_pixmap", ulong), ("background_pixel", ulong), ("border_pixmap", ulong), ("border_pixel", ulong),
                ("bit_gravity", ctypes.c_int), ("win_gravity", ctypes.c_int), ("backing_store", ctypes.c_int),
                ("backing_planes", ulong), ("backing_pixel", ulong), ("save_under", ctypes.c_int), ("event_mask", ctypes.c_long),
                ("do_not_propagate_mask", ctypes.c_long), ("override_redirect", ctypes.c_int), ("colormap", ulong), ("cursor", ulong)]


OVERRIDE_REDIRECT = 1 << 9  # CWOverrideRedirect

d = x.XOpenDisplay(None)
w = x.XCreateSimpleWindow(d, x.XDefaultRootWindow(d), 0, 0, 320, 240, 0, 0, 0x204060)
if kind == "menu":
    x.XChangeWindowAttributes(d, w, OVERRIDE_REDIRECT, ctypes.byref(Attributes(override_redirect=1)))
x.XStoreName(d, w, title.encode())
x.XMapWindow(d, w)
if ms:
    x.XFlush(d)
    time.sleep(ms / 1000)
x.XUnmapWindow(d, w)
x.XMapWindow(d, w)
gc = x.XCreateGC(d, w, 0, None)
end, i = time.time() + seconds, 0
while time.time() < end:
    i += 1
    x.XSetForeground(d, gc, 0x800000 | (i * 37 % 256) << 8)
    x.XFillRectangle(d, w, gc, 0, 0, 320, 240)
    x.XFlush(d)
    time.sleep(0.05)
