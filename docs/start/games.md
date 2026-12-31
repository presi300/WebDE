# Play games

Games run on the server and use its graphics card. Your device only shows the picture, so a light
laptop is enough.

## Start a game

1. Open **Apps** and start Steam, or the game itself.
2. In the game, turn on full screen.
3. Click in the game if it needs the mouse. **Esc** gives the mouse back.

To use a controller, connect it to the device in front of you and press any of its buttons. WebDE
tells you when it's ready. Games see an Xbox 360 controller.

## Change settings while you play

Press **Super+G**. The game keeps running behind the panel.

![Game settings over a full-screen game of patience](../images/game-settings.webp)

| If the game… | Change |
|---|---|
| stutters, or lags behind your hands | **Resolution** to a lower value, and then **Quality** |
| looks blurry | **Quality** to a higher level |
| uses too much of your connection | **Bandwidth limit** |

These settings only apply to games and full-screen windows, in this browser. The game's own settings
stay as they are.

> [!TIP]
> A network cable makes the biggest difference. If you play over Wi-Fi, use the 5 GHz band, near the
> router.

## If the controller doesn't work

Click in the page and press a button again. If WebDE says that controllers can't reach apps, it
isn't allowed to create them on the server yet:

<details>
<summary>Debian, Ubuntu or Arch Linux</summary>

Run this on the server, and restart that computer:

```sh
sudo usermod -aG input $USER
```

This also lets your programs read the keyboards connected to the server.

</details>

<details>
<summary>NixOS</summary>

WebDE's module allows it already. Log out of the server and in again. If that doesn't help, check
that your configuration doesn't turn off `services.webde.controllers.enable`.

</details>

<details>
<summary>Another Linux, with Nix</summary>

Run this on the server, and restart that computer:

```sh
echo 'KERNEL=="uinput", GROUP="input", MODE="0660", OPTIONS+="static_node=uinput"' | sudo tee /etc/udev/rules.d/60-webde-uinput.rules
sudo usermod -aG input $USER
```

This also lets your programs read the keyboards connected to the server.

</details>

## Read more

- [Game settings and widgets over a game](../guide/windows.md#game-settings)
- [Which graphics cards are tested](../guide/limitations.md#gpus)
