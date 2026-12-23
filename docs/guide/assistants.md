# AI assistants

Let an AI assistant, such as Claude Code, open apps in WebDE, see their windows, click and type: to
try out a program it's writing, for example, or to do something in an app for you. It connects over
[MCP](https://modelcontextprotocol.io), which many assistants speak.

## Before you add one

**An assistant can do what you can.** The apps it opens run as you, with all your files. It works in
a session of its own, which keeps it out of your windows, but that isn't a sandbox. A web page or a
document it reads can also try to talk it into something. Add only assistants you trust.

It's off until you switch it on. What an assistant sees (pictures of windows, the clipboard when it
reads it) goes to whoever runs it.

## Add an assistant

1. In Settings → Devices & sign-in, under **Assistants**, switch on **Let assistants use WebDE** and
   save.
2. Give the assistant a name, click **Add an assistant** and enter the WebDE password.
3. Copy what WebDE shows, now or never: the key in it isn't shown again. For Claude Code it's a
   command to run in a terminal on the server. For others it's an entry for their list of MCP servers.

Then ask it for something: "Open the text editor in WebDE and write a shopping list."

For an assistant on another device, replace the address in the command with the one shown below it.
WebDE accepts a key only over HTTPS there, and that device has to trust WebDE's certificate:
[Tailscale](vpn.md) can get you a real one. Assistants that run on a website, such as Claude.ai's
connectors, can't be added yet.

**Remove** ends an assistant's key at once. A key also ends when it goes unused for 90 days (**Forget
unused assistants after**).

## Watch it, and hold it up

The first app an assistant opens starts a session named after it. It's in the list of sessions with
yours: open it to watch. It works on while nobody does. An assistant can have four sessions.

While an assistant is in the session you're looking at, the bar says so. Click there for the last
things it did, and:

- **Pause**: it's told that it has to wait. **Let it go on** ends that.
- **Stop**: it can't do or see anything there until you let it go on. Its apps stay open.

A mark with its name shows where it last pointed. You share one pointer and one keyboard with it, so
when you click or type, it waits until you've been still for 5 seconds (**Wait for you**).

## In your own session

An assistant only gets into your own sessions if you choose **Mine too, if I say yes** next to its
name. When it wants to use one, WebDE asks you there first. If you let it in, it sees every window of
that session, until you stop it or it has done nothing for 15 minutes. After **Not now** it can't ask
again for 5 minutes.

## What it can't do

- Hear sound, or use the microphone and the camera.
- Use WebDE's own windows, such as Settings: it only sees apps. Its key opens nothing else of WebDE's.
- Read a window other than as a picture, so small text costs it a closer look.
