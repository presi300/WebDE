<!-- covers: docs/PRODUCT.md, docs/SHELLS.md, docs/APPS.md -->

# How WebDE works inside

This page explains it in plain words, for those who are curious or want to build something. The details are on GitHub.

![Three parts: the server and a session on one computer, and the shell in the browser](../images/parts.svg)

## Three parts

**The server** is a small web server. It decides who may come in, sends the page to your browser, and starts sessions.

**A session** is what your apps see as their desktop. It takes the pictures of their windows, and sends on what changed. Each
session is a program of its own. That's why your apps keep running when the server is updated, or your browser is closed.

**The shell** is the web page: bars, menus, window frames, Settings. It knows where each window is, and puts its picture there. A
desktop in Linux usually does this on the server. In WebDE, your browser does.

## How a picture gets to you

1. An app draws something new, such as a letter that you typed.
2. The session sends just that part, as an exact picture.
3. If a lot moves, as in a game, it makes a video instead, on the graphics card if it can. When things calm down, the exact picture
   follows.
4. The browser draws it into the window.

Your keys and clicks go the other way, and so does the sound of your microphone.

## Why it's made like this

- **Frames and menus are sharp and quick,** because they never travel.
- **Each device can have its own layout.** A phone gets another shell than a computer, for the same apps.
- **Anyone can build a shell,** with the tools of the web. See [Build a shell of your own](shell.md).

## Apps don't need to know

Ordinary Linux apps run unchanged, both new ones (Wayland) and older ones (X11). An app that follows the usual rules of a Linux
desktop has its icon, its notifications and its place in the bar here too.

## Read on

| You want to… | Read |
|---|---|
| change WebDE itself | [Contributing](../../CONTRIBUTING.md), and then [the architecture](../../docs/ARCHITECTURE.md) |
| make your app fit in | [Apps in WebDE](../../docs/APPS.md) |
| control WebDE from a program | [the HTTP API](../../docs/reference/http-api.md) |
| know what goes over the connection | [the wire protocol](../../docs/reference/wire-protocol.md) |
| see all of it | [the documentation on GitHub](../../docs/README.md) |
