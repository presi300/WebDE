<!-- covers: docs/guide/options.md, docs/guide/desktop.md -->

# Find your way around Settings

Open **Settings** from the bar or from **Apps**. If you know what you're looking for, type it into the search at the top left. It
looks through all sections.

![Settings with a search for "wallpaper", and the sections on the left](../images/set-settings.webp)

## What's in each section

| Section | What you find there |
|---|---|
| **Appearance** | [colours, wallpaper, effects](../yours/looks.md), window buttons, clock, screensaver, login screen |
| **Fonts & cursors** | the size of WebDE's text, its font, and the pointer |
| **Desktop & bars** | [bars, icons and widgets](../yours/bars.md) |
| **Displays & input** | keyboard layout, the Command key, tests for keys and the mouse. On the server's own screen also [its screens, mouse and touchpad](../server/screen.md) |
| **Keyboard shortcuts** | [all shortcuts](../everyday/shortcuts.md), and your own |
| **Sound** | [volumes, speakers, microphone](../everyday/sound.md), [camera](../devices/meetings.md) |
| **Streaming** | [speed and picture quality](../devices/speed.md) |
| **Apps** | pinned apps, apps that start by themselves, folders, compatibility |
| **Sessions** | [your sessions](../everyday/sessions.md), and what happens after a crash |
| **Assistants** | [AI assistants](../assistants/use.md), what they may do, and the chat |
| **Devices & login** | [your devices, new ones, the password](../devices/logging-in.md) |
| **Remote access** | [networks](../server/network.md), Tailscale and other VPNs |
| **System** | install WebDE as an app, restart it, its address, HTTPS, log level, reset |
| **About** | version, [logs and bug reports](../help/report.md), tips, the tour |

Less common settings are folded away at the end of each group.

## When a change counts, and where

Most settings apply right away. Some belong to the server: a bar with **Save** then appears at the bottom.

| Settings for | Apply | Examples |
|---|---|---|
| **the desktop** | at once, in all browsers | colours, wallpaper, bars, shortcuts |
| **this browser** | at once, only here | picture quality, speakers, microphone |
| **the server** | after you click **Save**, mostly for new sessions | keyboard layout for apps, folders, time limits |

**This browser**, **Server** or **Kiosk** next to a setting says where it belongs, if that isn't clear.

<details>
<summary>A setting says "Managed", "System default" or "Set at launch"</summary>

- **Managed:** it's fixed in the server's configuration, such as on NixOS. Change it there.
- **System default:** the value comes from there, but you can choose another.
- **Set at launch:** someone started WebDE with an option for it. It counts until WebDE starts without it.

</details>

<details>
<summary>Choose what new browsers start with</summary>

Picture quality and sound are separate for each browser. What a new one starts with is at the end of **Streaming**, **Sound** and
**Displays & input**, under **Defaults for other browsers**.

</details>

## Go back to how it was

- **One setting:** click **Reset** next to it. It appears once you've changed something.
- **Everything about the desktop's look:** **Settings → About → Reset the desktop**.
- **Everything about the server:** **Settings → System → Reset system settings**.

Your files, apps and devices stay in each case.

## Change settings without the browser

On the server, this opens a menu in the terminal, with the server's settings and how WebDE starts:

```sh
webde --menuconfig
```

To set them in a file or when you start WebDE, see [every option](file.md).
