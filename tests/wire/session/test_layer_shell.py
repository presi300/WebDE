"""Bars and launchers of other desktops (layer-shell)."""

from harness.apps import App
from harness.page import SCREEN, message

TOP, OVERLAY = 2, 3


def test_a_bar_reserves_space(page):
    bar = App(page, "bar", "layer.py", "bar")
    surface = page.expect(message("new_layer", namespace="webde-test-bar"), 10, "the bar")
    assert (surface["layer"], surface["keyboard"]) == (TOP, "none")
    page.expect(message("work_area", y=30, h=SCREEN[1] - 30), 10, "the work area below the bar")

    since = page.mark()
    bar.stop()
    page.expect(message("work_area", y=0, h=SCREEN[1]), 10, "the whole screen free again", since)


def test_a_launcher_takes_the_keyboard(page):
    launcher = App(page, "launcher", "layer.py", "launcher")
    surface = page.expect(message("new_layer", namespace="webde-test-launcher"), 10, "the launcher")
    assert (surface["layer"], surface["keyboard"]) == (OVERLAY, "exclusive")
    page.pump(0.5)
    page.type("t")
    launcher.wait_log("key t", 10, "a key typed into it")
