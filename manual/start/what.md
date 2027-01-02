<!-- covers: docs/PRODUCT.md -->

# What WebDE is

WebDE puts a whole Linux desktop into a browser tab. Windows, a taskbar, files, sound: it's all there, and you don't
install anything on the device in front of you.

![A WebDE desktop with a file manager, a text editor and a calculator](../images/desktop.webp)

## How it works

You install WebDE on one computer, the **server**. That can be your PC, or a small machine in a cupboard. Your apps and
files are there, and stay there.

![A server with the apps and files on the left, and a laptop, a tablet and a phone with a browser on the right](../images/how-it-works.svg)

Any other device opens the same desktop in its browser. When you close the browser, your apps keep running. Open WebDE
on another device, and everything is where you left it.

## What people use it for

- **One desktop everywhere.** Start on the computer, and go on from the sofa with a tablet.
- **Games on a light laptop.** They run on the server's graphics card, and you see the picture.
- **A home server with a real desktop,** without a screen connected to it.
- **The apps on your Linux PC,** while you're somewhere else.

## What you need

- **For the server:** a 64-bit PC with Linux. A graphics card from AMD or Intel makes video and games smooth. NVIDIA
  should work, but hasn't been tested. It also runs without one, more slowly.
- **For the other devices:** an up-to-date browser. Chrome, Edge, Safari and Firefox all work. Chrome and Edge can do
  the most, such as passing every key to your apps.
- **A network between them.** At home, that's your Wi-Fi or a cable. From elsewhere, it's a VPN such as Tailscale, which
  WebDE helps you set up.

<details>
<summary>Is it a remote desktop, like VNC or TeamViewer?</summary>

It does the same job in another way. Those programs send a video of a whole screen. In WebDE, the browser itself draws
the windows, bars and menus, and only the contents of your apps are sent. That's why menus and window frames are always
sharp, and why it has a layout of its own for phones.

</details>

<details>
<summary>Is it finished?</summary>

No. WebDE works, but it's a beta. Keep a copy of files that matter to you, as you would anyway, and have a look at
[what doesn't work yet](../help/limits.md).

</details>

<details>
<summary>What does it cost, and who sees my data?</summary>

WebDE is free, and its source code is open. It runs on your own computer, without an account. Nothing you do goes through
a service of ours, because there is none.

</details>

Next: [install WebDE](setup.md).
