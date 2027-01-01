"""Sound to the page, the microphone from it, and the mixer.

Careful in here: the sound server is the user's. Nothing sets a volume
(WirePlumber would remember it for that app everywhere), everything is short,
and node.dont-reconnect keeps a stream from moving to the user's speakers
when the session's own go away.
"""

import json
import os
import subprocess

import pytest

from harness.page import MICROPHONE, OPUS_MICROPHONE, OPUS_SOUND, SOUND, Page, message
from harness.server import sound_server
from harness.wait import Failed, until
from harness.websocket import WebSocket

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


def test_silence_wakes_nobody(new_webde, pipewire):
    """Nothing is recorded while no app plays, and a short sound after that
    still arrives from its start on. (In a sound server of the test's own: on the user's,
    something else may play.)"""
    webde = new_webde(**sound_server(pipewire))
    webde.set_up()
    session = webde.new_session()
    page = session.connect()
    page.expect(message("mixer"), 15, "the mixer")
    page.send({"t": "audio", "on": True})
    ours = "webde_" + "".join(c if c.isalnum() else "_" for c in page.hello["socket"])

    def woken(pid):
        with open(f"/proc/{pid}/status") as f:
            return sum(int(line.split()[1]) for line in f if "ctxt_switches" in line)

    pid = until(lambda: next(iter(session.helpers("parec")), None), 10, "the recording")
    page.pump(2)
    before = woken(pid)
    page.pump(2)
    assert woken(pid) - before < 20, "it sleeps (recording silence, it's woken 100 times a second)"

    page.sounds.clear()
    # 105 ms. (Less than 10 ms of its end may stay in the sound server.)
    frames = 48 * 105
    page.spawn(f"head -c {frames * 4} /dev/zero | tr '\\0' '\\7' | pacat --raw --rate=48000 --channels=2 --format=s16le --device={ours}")
    page.until(lambda: sum(m.count(7) for m in page.sounds if m[0] == SOUND) >= frames * 4 - 1920, 10, "a short sound, to its last 10 ms")


def test_the_mixer_lists_an_app_that_plays(page):
    play_noise(page, "webde-mixer-test")
    page.expect(lambda m: m["t"] == "mixer" and any(app["name"] == "webde-mixer-test" for app in m["apps"]), 15, "the app in the mixer")


def test_apps_that_know_only_pipewire_use_the_sessions_devices(new_webde, pipewire):
    """No variable tells them; they're moved. (In a sound server of the
    test's own, with devices they'd choose otherwise.)"""
    server = sound_server(pipewire)

    def pactl(*args):
        return subprocess.run(["pactl", *args], env={**os.environ, **server}, capture_output=True, text=True, check=True).stdout

    def default(kind, name):
        return subprocess.run(["pactl", f"set-default-{kind}", name], env={**os.environ, **server}, capture_output=True).returncode == 0

    def device(kind, program):
        """Where that program's stream is now."""
        one = {"sink-inputs": "sink", "source-outputs": "source"}[kind]
        devices = {d["index"]: d["name"] for d in json.loads(pactl("-fjson", "list", f"{one}s"))}
        return next((devices.get(s[one]) for s in json.loads(pactl("-fjson", "list", kind)) if s["properties"].get("node.name") == program), None)

    pactl("load-module", "module-null-sink", "sink_name=other")
    pactl("load-module", "module-null-sink", "media.class=Audio/Source/Virtual", "sink_name=other_mic", "channel_map=mono")
    # (WirePlumber keeps the defaults, and may still be starting.)
    until(lambda: default("sink", "other") and default("source", "other_mic"), 15, "the sound server to take its defaults")
    webde = new_webde(**server)
    webde.set_up()
    page = webde.new_session().connect()
    page.expect(message("mixer"), 15, "the mixer")
    ours = "webde_" + "".join(c if c.isalnum() else "_" for c in page.hello["socket"])
    page.spawn("timeout 20 pw-cat -p --raw --rate 48000 --channels 2 -P node.name=plays /dev/zero")
    page.spawn(f"timeout 20 pw-cat -r -P node.name=records {page.folder}/recorded.wav")
    until(lambda: device("sink-inputs", "plays") == ours, 10, "its sound in the session")
    until(lambda: device("source-outputs", "records") == f"{ours}_mic", 10, "the session's microphone for it")
    page.close()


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


def test_the_microphone_reaches_an_app_as_opus(page):
    """As a page that can encode it sends it, once `hello` said it may."""
    assert page.hello["microphone_opus"] is True
    # Packets to send: the session's own, of an app's noise.
    page.send({"t": "audio", "on": True, "opus": True})
    play_noise(page, "webde-opus-source", seconds=4)
    page.until(lambda: sum(m[0] == OPUS_SOUND for m in page.sounds) >= 200, 15, "2 s of Opus")
    packets = [m[2:] for m in page.sounds if m[0] == OPUS_SOUND]
    page.send({"t": "audio", "on": False})

    name = "webde_" + "".join(c if c.isalnum() else "_" for c in page.hello["socket"]) + "_mic"
    recorded = f"{page.folder}/recorded"
    page.spawn(f"timeout 5 parec --device={name} --raw --format=s16le --rate=48000 --channels=1 "
               f"--client-name=webde-opus-mic --property=node.dont-reconnect=true > {recorded}")
    page.pump(1)
    page.send(bytes([OPUS_MICROPHONE, 1]) + b"\xff" * 40)  # (not Opus: skipped)
    for i, packet in enumerate(packets[:200]):
        page.send(bytes([OPUS_MICROPHONE, 1 if i == 0 else 0]) + packet)
        page.pump(0.01)
    page.send({"t": "mic_off"})

    def heard():
        with open(recorded, "rb") as f:
            return any(f.read())

    page.until(heard, 6, "something other than silence in the recording")


class Sharer:
    """The page of another device that shares its microphone and speakers."""

    def __init__(self, webde, name="Laptop", **parts):
        self.webde = webde
        link = webde.post("/api/devices", {"name": name}, cookie=webde.owner)
        assert link.status == 200, f"a login for another device: {link}"
        self.cookie = webde.log_in(link.body["urls"][0])
        self.id = webde.get("/api/me", cookie=self.cookie).body["device"]["id"]
        self.server = self.open("/share")
        self.server.send({"t": "offer", "name": name, "microphone": True, "speakers": True, **parts})
        self.told("unused")
        self.session = None

    def open(self, path):
        return Page(WebSocket(self.webde.port, path, self.cookie, self.webde.tls), f"{self.webde.folder}/apps/sharer")

    def told(self, type, since=0):
        return self.server.expect(message(type), 5, f"the server to say {type}", since)

    def join(self, session, **device):
        """Connect to the session that uses it, as it's told to."""
        self.session = self.open(f"/s/{session.id}?share={self.id}")
        self.session.send({"t": "device", "name": "Laptop", "microphone": True, "speakers": True, **device})

    def use(self, session, microphone=True, speakers=True):
        return self.webde.post(f"/api/shared-devices/{self.id}/use", {"session": session.id, "microphone": microphone, "speakers": speakers}, cookie=self.webde.owner)

    def close(self):
        self.server.close()
        if self.session:
            self.session.close()


@pytest.fixture
def sharer(webde):
    laptop = Sharer(webde)
    yield laptop
    laptop.close()


def test_a_shared_device_is_offered_and_used_by_one_session(webde, session, sharer):
    listed = lambda: next((d for d in webde.get("/api/sessions", cookie=webde.owner).body["shared_devices"] if d["id"] == sharer.id), None)
    assert listed() == {"id": sharer.id, "name": "Laptop", "this_device": False, "microphone": True, "speakers": True, "camera": False, "used_by": None}
    with pytest.raises(Failed, match="403"):
        sharer.open(f"/s/{session.id}?share={sharer.id}")
    assert sharer.use(session).status == 200
    told = sharer.told("use")
    assert (told["session"], told["microphone"], told["speakers"]) == (session.id, True, True)
    assert listed()["used_by"]["id"] == session.id
    # Its place is only for it, not for other devices.
    with pytest.raises(Failed, match="403"):
        WebSocket(webde.port, f"/s/{session.id}?share={sharer.id}", webde.owner, webde.tls)
    other = webde.new_session("other")
    try:
        assert sharer.use(other).status == 409
    finally:
        other.end()
    sharer.server.send({"t": "bye"})
    until(lambda: listed() is None, 5, "it not to be offered")


def test_sound_goes_to_a_shared_device_and_back(page, session, sharer):
    page.send({"t": "audio", "on": True})
    sharer.use(session, microphone=False)
    sharer.join(session, microphone=False)
    page.expect(message("shared", state="on", speakers=True, microphone=False), 5, "the page to hear of it")
    play_noise(page, "webde-shared-sound", seconds=8)
    loud = lambda p: lambda: any(m[0] == SOUND and any(m[1:200]) for m in p.sounds)
    sharer.session.until(loud(sharer.session), 15, "the sound at the device")
    page.pump(0.3)
    assert not loud(page)(), "the page doesn't play it too"
    # Its connection breaks: the page plays it again at once.
    since = page.mark()
    sharer.session.close()
    page.expect(message("shared", state="lost"), 5, "the page to hear that it's lost", since)
    page.until(loud(page), 5, "the sound at the page")
    # Back within a minute.
    since = page.mark()
    sharer.join(session, microphone=False)
    page.expect(message("shared", state="on"), 5, "it to go on", since)
    since = page.mark()
    sharer.session.send({"t": "bye"})
    page.expect(message("shared", state="off"), 5, "it to stop", since)


def test_a_shared_device_that_goes_silent_is_lost(page, session, sharer):
    """A laptop that went to sleep doesn't close its connection."""
    sharer.use(session)
    sharer.join(session)
    page.expect(message("shared", state="on"), 5, "the page to hear of it")
    since = page.mark()
    page.expect(message("shared", state="lost"), 10, "the page to hear that it's lost", since)


def test_the_microphone_of_a_shared_device_reaches_an_app(page, session, sharer):
    sharer.use(session, speakers=False)
    sharer.join(session, speakers=False)
    page.expect(message("shared", state="on", microphone=True), 5, "the page to hear of it")
    name = "webde_" + "".join(c if c.isalnum() else "_" for c in page.hello["socket"]) + "_mic"
    recorded = f"{page.folder}/recorded"
    page.spawn(f"timeout 5 parec --device={name} --raw --format=s16le --rate=48000 --channels=1 "
               f"--client-name=webde-shared-mic --property=node.dont-reconnect=true > {recorded}")
    page.pump(1)
    for _ in range(150):
        sharer.session.send(bytes([MICROPHONE]) + os.urandom(48000 * 2 // 50))
        # The page switching its own off leaves this one on.
        page.send({"t": "mic_off"})
        page.pump(0.02)

    def heard():
        with open(recorded, "rb") as f:
            return any(f.read())

    page.until(heard, 6, "something other than silence in the recording")
