#!/usr/bin/env python3
"""A layer-shell surface for tests (wlr-layer-shell, through gtk-layer-shell).

Usage: layer.py DIR bar|launcher

  bar       a 30 px bar along the top, on the top layer, reserving its
            height (an exclusive zone), no keyboard; namespace `webde-test-bar`
  launcher  a 300×200 box in the middle, on the overlay layer, taking the
            keyboard exclusively; namespace `webde-test-launcher`. Keys typed
            into it are logged.

It appends to DIR/log: "ready", and "key <name>" for each key it gets.
"""

import os
import sys

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
gi.require_version("GtkLayerShell", "0.1")
from gi.repository import Gdk, Gtk, GtkLayerShell  # noqa: E402

DIR, KIND = sys.argv[1], sys.argv[2]
BAR_HEIGHT = 30
LAUNCHER = (300, 200)
os.makedirs(DIR, exist_ok=True)
LOG = open(os.path.join(DIR, "log"), "a", buffering=1)

win = Gtk.Window()
GtkLayerShell.init_for_window(win)
if KIND == "bar":
    GtkLayerShell.set_namespace(win, "webde-test-bar")
    GtkLayerShell.set_layer(win, GtkLayerShell.Layer.TOP)
    for edge in (GtkLayerShell.Edge.TOP, GtkLayerShell.Edge.LEFT, GtkLayerShell.Edge.RIGHT):
        GtkLayerShell.set_anchor(win, edge, True)
    win.set_size_request(-1, BAR_HEIGHT)
    GtkLayerShell.set_exclusive_zone(win, BAR_HEIGHT)
    win.add(Gtk.Label(label="test bar"))
else:
    GtkLayerShell.set_namespace(win, "webde-test-launcher")
    GtkLayerShell.set_layer(win, GtkLayerShell.Layer.OVERLAY)
    GtkLayerShell.set_keyboard_mode(win, GtkLayerShell.KeyboardMode.EXCLUSIVE)
    win.set_size_request(*LAUNCHER)
    win.add(Gtk.Label(label="test launcher"))
    win.connect("key-press-event", lambda _w, e: print("key", Gdk.keyval_name(e.keyval), file=LOG))
win.connect("destroy", Gtk.main_quit)
win.show_all()
print("ready", file=LOG)
Gtk.main()
