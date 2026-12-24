# WebDE

**A Linux desktop you use from a web browser.**

WebDE runs your Linux apps on one machine and shows them in a browser tab on any device: another
computer, a tablet or a phone. It supports GTK, Qt, Electron and X11 apps, Flatpaks and games. The
desktop itself, with its windows, taskbar, menus and settings, is a web page. The apps run on the
server and use its GPU.

> **Status:** WebDE is a working proof of concept, so expect rough edges. Read [Security](#security)
> before you make it available to other devices.

## What you get

- **A full desktop in a tab:** windows that you can move, resize and snap, a taskbar, an app menu with
  search, a tray, notifications, desktop icons and widgets. You can customize all of it, including
  themes, wallpapers, fonts, cursors, and bars at any edge of the screen.
- **Smooth games and video:** windows with a lot of movement are streamed as hardware-encoded video,
  and still ones without any loss of quality. The stream adapts to your network, including Wi-Fi. Game
  controllers, rumble and mouse capture work.
- **Sound, clipboard and files:** sound and microphone, a clipboard shared in both directions, and
  drag and drop of files from your device. You can also upload files in apps' file dialogs.
- **Meetings:** apps can use your browser's camera and share your screen. You can also use your
  laptop's camera, microphone, speakers or earbuds in a session on your desktop computer.
- **Sessions:** you can have several desktops. They keep running when you close the tab, and you can
  continue on any device.
- **A phone mode:** on a phone, WebDE has full-screen apps, a home screen, an app switcher and an
  on-screen keyboard.
- **AI assistants, if you want them:** these are off by default. An assistant can use apps in a session
  of its own while you watch, or answer in a chat. See [AI assistants](docs/guide/assistants.md).
- **Integration with your system:** password prompts (polkit), media keys, dark mode and accent colours
  in apps, Mac keyboard shortcuts and a system monitor.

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

After you rebuild, **WebDE appears on your login screen** (SDDM, GDM, ly and others). Log in with it to
use WebDE in full screen on that machine. Other devices can connect at the same time. To start WebDE at
boot without anyone logging in, or on a machine without a screen, see
[the NixOS options](docs/guide/install.md#options-of-the-nixos-module).

### Debian 13 and Ubuntu 26.04

Download the `.deb` for your distribution from the latest release, and then run:

```sh
sudo apt install ./webde-*.deb
webde                         # then open the login link it prints
```

**WebDE** is now also on the login screen, for using it in full screen on that machine. To start it at
boot, and for more details, see [On Debian and Ubuntu](docs/guide/install.md#on-debian-and-ubuntu).

### Docker

To run a desktop with its own apps in a container, see [WebDE in Docker](docs/guide/docker.md).

### Any Linux with Nix

```sh
nix run github:presi300/WebDE      # then open the login link it prints
```

This includes GPU drivers for AMD and Intel. With NVIDIA's own driver, WebDE runs without the GPU. See
[Without NixOS](docs/guide/install.md#without-nixos).

### From source

```sh
git clone https://github.com/presi300/WebDE.git && cd WebDE
nix develop                   # Rust, Node.js, ffmpeg and some test apps
cargo run --release           # then open the login link it prints
```

You need a Linux machine with a GPU. AMD and Intel work best. For NVIDIA, see the
[limitations](docs/guide/limitations.md#gpus). Sound requires PulseAudio or PipeWire, and the camera
requires PipeWire.

## Using it

1. **Log in.** On the machine that runs WebDE, open the link that WebDE prints when it starts, or run
   `webde --login-link` to get one. If you use WebDE from the login screen, you're already logged in.
2. **Set a password** when WebDE asks for one. It unlocks devices that locked because they weren't used
   for a while. It doesn't log in new devices.
3. **Add another device.** Start WebDE with `--listen 0.0.0.0:8080`, or set `listen` in the NixOS
   module. Then go to Settings → Devices & login → Add a device, and open the link or scan the QR code
   on the other device. The address starts with `https://`. The first time, the browser warns you about
   WebDE's own certificate. Accept it, because sound, video and the clipboard require HTTPS.
4. **Click anywhere in the page** to turn on sound, because browsers require a click first. The speaker
   in the taskbar has the volume of each app, and the microphone.
5. **Start apps** from the **Apps** menu. You can also type a command there.

Some things that are useful to know:

- **Sessions:** each session is a separate desktop with its own apps. Click the sessions button in the
  taskbar to start another one. Sessions keep running when you close the tab. To return to them, open
  WebDE again on any device.
- **On a phone,** choose **Mobile session**. Pull down the top bar for quick settings. The bottom bar has
  Back, Home and your open apps.
- **Windows:** drag the title bar to move a window, or hold **Alt** and drag anywhere in it. To resize
  it, hold **Alt** and drag with the right button.
- **Game controllers:** press a button on the controller while the page has focus. Browsers only reveal
  controllers after that.
- **Games that capture the mouse:** click in the game's window. Press Esc to release the mouse.
- **Password prompts** from apps, for example when you install software or mount a disk, appear in the
  page.

## Settings worth a look

You can open **Settings** from the app menu or the quick settings in the taskbar. Use its search to find
any setting.

| If… | Try this |
|---|---|
| The picture is choppy or blurry over Wi-Fi | Set **Streaming → Motion** to **Smoothness**, or choose a lower **Quality**. |
| Your screen has a high resolution and the connection is slow | Lower **Streaming → Resolution**. 50 % needs about a quarter of the data. |
| You use a Mac | Choose what the Command key does, under **Displays & input → Command (⌘) key**. By default, it works as Ctrl. |
| Keys or the mouse don't work as expected | Use the **Key test** and the **Mouse capture test**, under **Displays & input → Tests**. |
| You want to know what uses the processor or network, or an app hangs | Open the **System monitor** from the app menu or the quick settings. |
| An app is too loud, or you want to use another microphone | Go to **Sound**, or click the speaker in the taskbar. You can also use [another device's](docs/guide/meetings.md) speakers, microphone and camera. |
| You use the server's own screen (the kiosk) | Set its mouse, keyboard, resolution and scale under **Displays & input**, and its shortcuts under **Keyboard shortcuts**. |
| WebDE was updated | Choose **System → Restart WebDE**. Your apps keep running. |

## Security

A logged-in browser controls the desktop and can run programs as you. Each browser therefore has to log in
once with a one-time link, from `webde --login-link` on the server or from Settings → Devices & login on a
device that's already logged in. You also need to set a password, which only unlocks paired devices that are
locked. A stronger login service is planned. See [Logging in](docs/guide/logging-in.md).

By default, WebDE is only available on the server itself (`127.0.0.1`). If you make it available on your
network:

- Only do this on a network you trust, such as your LAN or a VPN like Tailscale or WireGuard. Never expose
  WebDE directly to the internet.
- Keep HTTPS on, which is the default. Otherwise, passwords and the contents of the clipboard are sent
  unencrypted.
- If other web services run on the same host name, give WebDE a host name of its own. Browsers send cookies
  to every port of a host name. See [Protections](docs/guide/logging-in.md#protections).

## When something doesn't work

| Problem | What to do |
|---|---|
| There's no sound on another device | Open WebDE with **https://**, not http://, and click once in the page. Click the speaker in the taskbar, and check that **Speakers** is set to **This device**. |
| The browser warns about the certificate every time | Install `~/.config/webde/tls/cert.pem` as a trusted certificate on the device. |
| Password prompts appear on the server's own screen | Start WebDE from the login screen, or run it in a login of its own. See [Password prompts](docs/reference/polkit.md). |
| An app opens on the server's own screen instead | The app is already running there. This happens with browsers, VS Code and Steam. WebDE offers to close it there, or to use a separate profile. |
| Controllers don't reach games | WebDE needs access to `/dev/uinput`. See [Game controllers](docs/guide/controllers.md). |
| The keyboard doesn't work correctly on a Mac | Use the **Key test** under Settings → Displays & input → Tests, and report what it shows. |
| The keyboard layout is wrong | Set **Keyboard layout for apps** under Settings → Displays & input to the layout of the keyboard you're using. |
| WebDE crashed or doesn't work correctly | Open **Settings → About → Logs and bug reports** for the logs and crash reports. To report an issue, attach the **Bug report** from there, or from `webde --report`. For more detailed logs, set **System → Log level** to **Debug**. See [Logs](docs/guide/logs.md). |

## Learn more

[The documentation](docs/README.md) has a page for each topic. Good places to start:

- [Installing WebDE](docs/guide/install.md), [Options](docs/guide/options.md) and
  [Using WebDE from other devices](docs/guide/other-devices.md)
- [The desktop](docs/guide/desktop.md), [Windows](docs/guide/windows.md),
  [Keyboard shortcuts](docs/guide/shortcuts.md) and [Sessions](docs/guide/sessions.md)
- [Streaming](docs/reference/streaming.md) and [Known limitations](docs/guide/limitations.md)

To help with WebDE or change its code, start with [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

WebDE is free software under the [GNU Affero General Public License](LICENSE), version 3 or (at your
option) any later version. You may use, change and share it. Whoever you give it to, and whoever uses
a WebDE you changed over a network, must be able to get its source under the same licence. Apps you
run in WebDE aren't affected.

Smithay, in `vendor/smithay`, has [a licence of its own](vendor/smithay/LICENSE.txt) (MIT).
