# Product

<!-- impeccable:product-schema 1 -->

What WebDE is and who it's for, for anyone (or any tool) designing its UI. How the UI looks and behaves
is in [DESIGN.md](DESIGN.md).

## Platform

web

## Users

WebDE has no single target audience. It's meant to work equally well as:

- **A self-hosted desktop:** someone runs it on their own machine or home server, and uses that
  desktop from any browser, or on the machine's own screen (the kiosk).
- **A game streaming service:** someone plays games that run on a machine with a GPU, from another
  device.
- **A general remote desktop:** someone needs the apps and files of one Linux machine while they're at
  another computer, a tablet or a phone.

A design doesn't favour one of these at the cost of the others.

## Product Purpose

WebDE runs Linux apps on one machine and shows them as a full desktop in a browser tab, on any device.
It works when the desktop feels like one that runs on the device itself, and when people can leave it
on one device and continue on another.

## Positioning

The window manager and the shell are a web page, not a video of a remote screen: windows, bars, menus
and settings are drawn by the browser, and only the apps' content is streamed. The device that connects
needs nothing but a browser.

## Operating Context

- Mostly a browser tab, on anything from a phone to a large monitor, with a mouse, a touch screen, a
  keyboard or a game controller. Also in full screen on the server's own screen, the kiosk.
- Networks from the same machine to slow Wi-Fi and connections from afar.
- Sessions stay open for days. Several devices can use WebDE at the same time.

## Capabilities and Constraints

- Runs GTK, Qt, Electron and X11 apps, Flatpaks and games.
- It's a working proof of concept: the README says so, and nothing should promise more.
- People choose the accent, the colour scheme, light or dark, the fonts, the text size, the corners,
  the wallpaper and where the bars are. A design has to work with all of them.
- The default shell keeps its current look. Work on it refines that look and doesn't replace it. Where
  a tool's general advice disagrees with docs/DESIGN.md or docs/COMPONENTS.md, those two win.
- Screens are built from the kit's components and tokens (docs/COMPONENTS.md, docs/CONVENTIONS.md).
- The page where a new device is paired stays as basic as possible. It isn't the login screen.
- Terminology: "session", "the server", "the kiosk", "device".

## Brand Commitments

- The name is written "WebDE".
- Text is plain, in sentence case, and says what something does. "Words" in docs/DESIGN.md has the
  rules.

## Evidence on Hand

There are no testimonials, user numbers or case studies. Don't make any up.

## Product Principles

- The apps are the point. The shell frames them and gets out of the way.
- A browser tab comes first. What only helps the kiosk comes last.
- It's personal: people can change how it looks and works.
- It's honest about its state: connecting, slow or gone, in words, where the person is looking.

## Accessibility & Inclusion

The target is WCAG 2.2 AA. It hasn't been audited against that yet. Also: every control works from the
keyboard with a visible focus, and state is never shown by colour alone.
