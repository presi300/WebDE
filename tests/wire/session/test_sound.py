"""Sound to the page, the microphone from it, and the mixer.

Careful in here: the sound server is the user's. Nothing sets a volume
(WirePlumber would remember it for that app everywhere), everything is short,
and node.dont-reconnect keeps a stream from moving to the user's speakers
when the session's own go away.
"""

import os

import pytest

from harness.page import MICROPHONE, OPUS_SOUND, SOUND, message

pytestmark = pytest.mark.usefixtures("sound")


def play_noise(page, name, seconds=5):
    bytes_a_second = 48000 * 2 * 2
    page.spawn(f"head -c {bytes_a_second * seconds} /dev/urandom | timeout {seconds + 1} pacat --rate=48000 --channels=2 --format=s16le "
               f"--client-name={name} --property=node.dont-reconnect=true")


def test_sound_reaches_the_page(page):
    """As Opus to a page that can decode it, unless its settings say not to."""

    def wait_for(matches, what, timeout=5):
        page.sounds.clear()
        return page.until(lambda: next(filter(matches, page.sounds), None), timeout, what)

    page.send({"t": "audio", "on": True})
    play_noise(page, "webde-sound-test", seconds=6)
    wait_for(lambda m: m[0] == SOUND and any(m[1:200]), "sound from an app", 15)

    page.send({"t": "audio", "on": True, "opus": True})
    first = wait_for(lambda m: m[0] == OPUS_SOUND, "the sound as Opus")
    assert first[1] == 1, "its first packet starts a stream"
    later = wait_for(lambda m: m[0] == OPUS_SOUND and m[1] == 0, "more Opus")
    assert len(later) < 1000, "a packet is small (uncompressed it's 1921 bytes)"

    page.send({"t": "stream", "sound": "uncompressed"})
    wait_for(lambda m: m[0] == SOUND, "uncompressed sound when asked for")


def test_the_mixer_lists_an_app_that_plays(page):
    play_noise(page, "webde-mixer-test")
    page.expect(lambda m: m["t"] == "mixer" and any(app["name"] == "webde-mixer-test" for app in m["apps"]), 15, "the app in the mixer")


def test_the_microphone_reaches_an_app(page):
    """The browser's is the session's virtual one, which apps record from."""
    name = "webde_" + "".join(c if c.isalnum() else "_" for c in page.hello["socket"]) + "_mic"
    recorded = f"{page.folder}/recorded"
    page.spawn(f"timeout 5 parec --device={name} --raw --format=s16le --rate=48000 --channels=1 "
               f"--client-name=webde-mic-test --property=node.dont-reconnect=true > {recorded}")
    page.pump(1)
    # 3 s of noise in 20 ms pieces, as a page sends it.
    for _ in range(150):
        page.send(bytes([MICROPHONE]) + os.urandom(48000 * 2 // 50))
        page.pump(0.02)
    page.send({"t": "mic_off"})

    def heard():
        with open(recorded, "rb") as f:
            return any(f.read())

    page.until(heard, 6, "something other than silence in the recording")
