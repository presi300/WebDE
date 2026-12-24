# WebDE

**A Linux desktop you use from a web browser.**

WebDE runs your real Linux apps (GTK, Qt, Electron, X11 apps through Xwayland, Flatpaks,
games) on one machine, and shows them in a browser tab on any device: another computer,
a tablet, a phone. The whole desktop (windows, taskbar, menus, settings) is a web page;
the apps themselves run on the host, with its GPU.

> **Status:** a working proof of concept. Expect rough edges, and read
> [Security](#security) before letting anything but `localhost` reach it.

## What you get

- **A full desktop in a tab**: movable, resizable windows, a taskbar with an app launcher
  (categories, your frequent apps, search; Super or Alt+F1),
  an icon per app (hover to see its windows), a tray, notifications, desktop icons and widgets. All of it can be customized:
  themes, wallpapers, fonts, cursors, bars on any edge.
- **Smooth enough for games and video**: busy windows are streamed as hardware-encoded
  video, still ones losslessly, adapting to your network (it holds up over Wi-Fi). Game
  controllers, mouse capture and rumble work.
- **Sound and microphone**, **clipboard** both ways, **drag and drop** of files from the
  device you're browsing on, and **file dialogs** that can upload from it.
- **Meetings**: apps see your browser's camera and can share your screen, and you can use your laptop's camera, microphone,
  speakers or earbuds in the session on your desktop computer.
- **Several desktops ("sessions")** that keep running when you close the tab, and come
  back where you left them from any device.
- **A phone mode**: on a phone, WebDE behaves like one (full-screen apps, home screen,
  app switcher, on-screen keyboard).
- **AI assistants, if you want them**: off by default. One you add can use apps in a session of its
  own while you watch, or answer in a chat ([more](docs/guide/assistants.md)).
- **Fits in**: password prompts (polkit), media keys, dark mode and accent colours for
  apps, Mac keyboard shortcuts, a system monitor.

## Install

### NixOS (recommended)

Add WebDE to your flake and enable it:

```nix
{
  inputs.webde.url = "github:presi300/WebDE";

  outputs = { nixpkgs, webde, ... }: {
    nixosConfigurations.my-machine = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux";
      modules = [
        ./configuration.nix
        webde.nixosModules.default
        {
          services.webde = {
            enable = true;
            listen = "0.0.0.0:8080";   # reachable from your network (default: only the server itself)
            openFirewall = true;
          };
        }
      ];
    };
  };
}
```

After rebuilding, **WebDE appears on your login screen** (SDDM, GDM, ly…). Log in with it
and WebDE starts as you, full-screen on that machine, and other devices can connect at
the same time. Want it running at boot instead, with no one logging in, or headless? See
[the NixOS options](docs/guide/install.md#options-of-the-nixos-module).

### Debian 13 and Ubuntu 26.04

Download the `.deb` for yours from the latest release, then:

```sh
sudo apt install ./webde-*.deb
webde                         # then open the login link it prints
```

It's also on the login screen now, as **WebDE**, to use it full-screen on that machine.
[More about it](docs/guide/install.md#on-debian-and-ubuntu), such as running it at boot.

### Docker

A desktop in a container, with its own apps: [WebDE in Docker](docs/guide/docker.md).

### Any Linux with Nix

```sh
nix run github:presi300/WebDE      # then open the login link it prints
```

It brings the GPU drivers for AMD and Intel along. With NVIDIA's own driver it runs without the GPU
([more](docs/guide/install.md#without-nixos)).

### From source

```sh
git clone … && cd webde
nix develop                   # Rust, Node.js, ffmpeg and some test apps
cargo run --release           # then open the login link it prints
```

You need a Linux machine with a GPU (AMD and Intel work best; see the
[limitations](docs/guide/limitations.md) about NVIDIA) and PulseAudio or PipeWire
for sound (the camera needs PipeWire).

## Using it

1. Log in: open the link WebDE prints when it starts (or run `webde --login-link`) in a
   browser on the machine running WebDE. The login screen's WebDE session logs itself in.
   The first time, WebDE asks you to set a password: it unlocks paired devices that locked
   (unused for a while, the kiosk at start or left idle); it never pairs a new one.
   For another device, start WebDE with `--listen 0.0.0.0:8080` (or set `listen` in the
   NixOS module), then use Settings → Devices & sign-in → Add a device: open the link (or scan the
   code) on that device. It opens **https://*that-machine*:8080**.
2. From another device the browser warns about the certificate the first time: WebDE
   makes its own. Accept it. HTTPS is required for sound, video and the clipboard.
3. Click anywhere once to turn on sound (browsers want a click first). The **speaker** in
   the taskbar has the volume of each app and the microphone.
4. Start apps from the **Apps** menu. You can also type any command into it.

A few things worth knowing:

- **Sessions**: each session is a separate desktop with its own apps. Open more from the
  Sessions button in the taskbar. They keep running when you close the tab; open the
  page again (from anywhere) to get back to them.
- **On a phone**, pick "New mobile session" (it's the default on a phone). Pull down the
  top bar for quick settings, and use the bottom bar for Back, Home and your open apps.
- **Moving windows**: drag the title bar, or hold **Alt** and drag anywhere in the
  window. Hold **Alt** and drag with the right button to resize.
- **Game controllers**: press a button on the controller while the page has focus;
  browsers only reveal controllers after that.
- **Games that capture the mouse**: click into the game window; Esc lets go.
- **Password prompts** from apps (installing, mounting disks…) appear as a dialog in the page.

## Settings worth a look

Everything lives in **Settings** (in the taskbar's status menu, the dot by the clock, and
the app menu; its search finds any setting):

| If… | Try |
|---|---|
| it's choppy or blurry over Wi-Fi | **Streaming → Motion: Smoothness**, or a lower **Quality** |
| your screen is high-DPI and the link is slow | **Streaming → Resolution**: a lower share, such as 50 % (a quarter of the data) |
| you're on a Mac | **Displays & input → Command (⌘) key** (Ctrl, Mac-style, is the default) |
| keys or the mouse misbehave | the **Key test** and **Mouse capture test** in Displays & input (under Advanced) |
| you want to see what's using the CPU or network, or end an app that hangs | the **System monitor** (Apps menu, or click the connection status): Processes, Performance and Sessions, like Task Manager |
| an app is too loud, or you want another microphone | **Sound** (or the taskbar's speaker): a volume for every app, this device's speakers, microphone and camera, or [another device's](docs/guide/meetings.md) |
| you use the machine's own screen (the login session) | **Displays & input → Kiosk**: mouse acceleration, keyboard, resolution and scale; its shortcuts are under **Keyboard shortcuts** |
| WebDE was updated | **System → Restart WebDE** (your apps keep running) |

## Security

Every browser has to log in once, with a one-time link: `webde --login-link` on this
machine, or Settings → Devices & sign-in → Add a device for another device (see
[Logging in](docs/guide/logging-in.md)). A password is required, but only unlocks
devices that are already paired and locked; a stronger login service is planned. By default WebDE only listens on the server itself (`127.0.0.1`). If
you open it to your network:

- only do so on a network you trust (your LAN, or a VPN such as Tailscale or WireGuard),
  never straight on the internet;
- keep HTTPS on (the default) so passwords and clipboard contents aren't sent in the clear;
- give WebDE a host name of its own if other web services run on the same one: browsers
  send cookies to every port of a host name (see [protections](docs/guide/logging-in.md#protections)).

## When something doesn't work

| Problem | What to do |
|---|---|
| No sound from another device | Use **https://**, not http://, click once in the page, and check that **Speakers** is on **This device** under the taskbar's speaker |
| Certificate warning every time | Accept it once per device, or install `~/.config/webde/tls/cert.pem` as trusted |
| Password prompts appear on the host's own screen | Use the login screen's WebDE session or run WebDE in its own login; see [polkit](docs/reference/polkit.md) |
| An app opens on the host's screen instead | It's already running there (browsers, VS Code, Steam); WebDE offers to close it there or use a separate profile |
| Controllers don't reach games | WebDE needs access to `/dev/uinput`; see [controllers](docs/guide/controllers.md) |
| Keyboard doesn't work on a Mac | Try the Key test in Settings → Displays & input (under Advanced) and report what it shows |
| Wrong keyboard layout | Set the layout of the device you browse from in Settings → Displays & input → Keyboard layout for apps |
| Something crashed or misbehaves | **Settings → About → Logs** has WebDE's logs and crash reports; **Bug report** collects what to attach to an issue (`webde --report` from a terminal). For more detail, set **System → Log level** to Debug. See [logs](docs/guide/logs.md) |

## Learn more

[The documentation](docs/README.md) has a page per topic. Good places to start:

- [installing](docs/guide/install.md), [all options](docs/guide/options.md) and
  [using WebDE from other devices](docs/guide/other-devices.md)
- [the desktop](docs/guide/desktop.md), [windows](docs/guide/windows.md),
  [shortcuts](docs/guide/shortcuts.md) and [sessions](docs/guide/sessions.md)
- [streaming](docs/reference/streaming.md), and [what doesn't work](docs/guide/limitations.md)

Want to help, or change WebDE's code? Start with [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

WebDE is free software under the [GNU Affero General Public License](LICENSE), version 3 or (at your
option) any later version. You may use, change and share it. Whoever you give it to, and whoever uses
a WebDE you changed over a network, must be able to get its source under the same licence. Apps you
run in WebDE aren't affected.

Smithay, in `vendor/smithay`, has [a licence of its own](vendor/smithay/LICENSE.txt) (MIT).
