<!-- covers: docs/guide/desktop.md, docs/guide/windows.md -->

# Change the look

WebDE can look very different. This is the same desktop as on the other pages, with a light colour scheme and the bar at
the top:

![A light desktop with the bar at the top, and the same apps open](../images/another-look.webp)

Everything is in **Settings → Appearance**. Changes show right away, on all your devices.

## Colours

Choose one of the schemes: WebDE's own in dark or light, Nord, Gruvbox or Catppuccin. Below them, pick an **Accent
colour** for buttons and switches.

![The colour schemes in Settings, and the accent colours below them](../images/set-appearance.webp)

Your apps turn dark or light with it. To give them the scheme's own colours too, open **App colours**, and turn it on for
terminals, or for GTK and KDE apps.

<details>
<summary>Add a colour scheme of your own</summary>

Click **Add a scheme…**, and open or paste a [base16](https://github.com/tinted-theming/schemes) file. There are hundreds
of them. Where a text would be hard to read, WebDE makes it lighter or darker.

</details>

<details>
<summary>If an app keeps its old colours</summary>

- **GTK and KDE apps** take the colours when you open them again.
- **Older GTK apps** (GTK 3) need the theme [adw-gtk3](https://github.com/lassekongo83/adw-gtk3).
- **Other Qt apps** only follow dark or light.
- **Terminals from a Flatpak** keep their own colours.
- **GTK apps from a Flatpak** need permission to read them:

  ```sh
  flatpak override --user --filesystem=xdg-config/gtk-4.0:ro --filesystem=xdg-config/gtk-3.0:ro
  ```

For GTK, WebDE adds a file `webde.css` to your own GTK settings, so these colours also show in your other desktops. It's
removed when you turn the setting off. If Stylix or Home Manager manages those settings, WebDE leaves them alone.

</details>

## Wallpaper

Under **Wallpaper**, click one to use it. To add more:

- **Add from the server…** offers the pictures installed there. **Browse files…** lets you choose any other picture, or
  send one from your device.
- **Add a link or colour…** takes the address of a picture, or a plain colour.

Tides and Northern lights are animated. They stand still while you work, and move on the login screen and when you take a
break. You can also [make your own](shaders.md).

<details>
<summary>An animated wallpaper makes my device slow or loud</summary>

Set **Animate the wallpaper** to **Automatic** or **Off**. That only changes this browser. **Performance on this device**
shows how demanding a wallpaper is. Wallpapers also stand still if your device is set to reduce motion.

</details>

## Text, fonts and the pointer

Under **Settings → Fonts & cursors**, you can make WebDE's text larger, and change its font and the pointer.

Your apps have a font of their own: **Settings → Appearance → App font**. The **Icon theme** is there as well.

## Windows

Under **Windows**, you can:

- move the window buttons to the left or right, or turn them into coloured circles;
- make the corners rounder or square;
- centre the titles;
- choose what a double-click on the title bar does;
- turn off snapping at the edges of the screen.

## When you take a break

After five minutes without you, the windows fade away, and only the wallpaper and the time are left. Any key or movement
brings everything back. This doesn't happen during videos, calls and games.

Change the time under **Screensaver**, or turn it off there.

It doesn't lock WebDE. For that, see [locking](../devices/logging-in.md#unlock-a-device).

## The login screen

Under **Login screen**, choose the wallpaper and the greeting for devices that are locked. **Preview the login screen**
shows how it looks.

## If everything feels slow

Under **Effects**, turn off **Translucent panels** first. Blurring what's behind them is hard work for a device without a
good graphics card. **Animations** can go too.

For developers: [the desktop in detail](../../docs/guide/desktop.md).
