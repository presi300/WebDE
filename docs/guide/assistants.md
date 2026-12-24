# AI assistants

Let an AI assistant, such as Claude Code, open apps in WebDE, see their windows, click and type: to
try out a program it's writing, for example, or to do something in an app for you. It connects over
[MCP](https://modelcontextprotocol.io), which many assistants speak.

## Before you add one

**Assistants have the same access as you.** The apps it opens run as you, with all your files. It works in
a session of its own, which keeps it out of your windows, but that isn't a sandbox. A web page or a
document it reads can also try to talk it into something. Add only assistants you trust.

It's off until you switch it on. What an assistant sees (pictures of windows, the clipboard when it
reads it) goes to whoever runs it.

## Add an assistant

1. In Settings → Devices & login, under **Assistants**, switch on **Let assistants use WebDE** and
   save.
2. Give the assistant a name, click **Add an assistant** and enter the WebDE password.
3. Copy what WebDE shows, now or never: the key in it isn't shown again. For Claude Code it's a
   command to run in a terminal on the server. For others it's an entry for their list of MCP servers.

Then ask it for something: "Open the text editor in WebDE and write a shopping list."

For an assistant on another device, replace the address in the command with the one shown below it.
WebDE accepts a key only over HTTPS there, and that device has to trust WebDE's certificate:
[Tailscale](vpn.md) can get you a real one. Assistants that run on a website, such as Claude.ai's
connectors, can't be added yet.

**Instructions** is for what every assistant should know before anything you ask: how to answer, where
to put files, what to leave alone. The chat's program gets them as a system prompt, added to its own, or
ahead of the first message if it can't take one. The others get them with WebDE's own instructions when
they connect; how closely an assistant follows them is up to it. A conversation that has begun keeps to
what it was told.

Under **Preferred apps** you can choose the browser, music player and so on that assistants open.
Every assistant is told, the chat too, and "open the browser" then means that one. You can still ask for
another by name. Nothing else in WebDE goes by these choices, nor do links opened in apps. A
conversation or assistant that's already running may only notice a change when it next looks for an app.

**Remove** ends an assistant's key at once. A key also ends when it goes unused for 90 days (**Remove unused
assistants after**).

## Watch it, and hold it up

The first app an assistant opens starts a session named after it. It's in the list of sessions with
yours: open it to watch. It works on while nobody does. An assistant can have four sessions.

While an assistant is in the session you're looking at, the bar says so. Click there for the last
things it did, and:

- **Pause**: it's told that it has to wait. **Resume** ends that.
- **Stop**: it can't do or see anything there until you choose **Resume**. Its apps stay open.

A mark with its name shows where it last pointed. You share one pointer and one keyboard with it, so
when you click or type, it waits until you've been still for 5 seconds (**Pause while you work**).

## In your own session

An assistant only gets into your own sessions if you choose **My sessions too, after asking** next to its
name. When it wants to use one, WebDE asks you there first. If you let it in, it sees every window of
that session, until you stop it or it has done nothing for 15 minutes. After **Don’t allow** it can't ask
again for 5 minutes.

## Chat with one in WebDE

An agent program on the server can answer in a chat of WebDE's own: a window (**Assistant** in the app
menu) and a [widget](desktop.md#desktop-icons-and-widgets). It uses apps like any other assistant, and
can also read your files and run commands on the server.

1. In Settings → Devices & login, under **Assistants**, switch on **Let assistants use WebDE**.
2. Under **Install chat programs**, choose **Show available programs**, then **Install** next to one of them:
   Claude Code, Codex, Copilot CLI, Gemini CLI, Goose or OpenCode. It asks for the WebDE password,
   because the program will run as you. When it's installed, it's chosen under **Chat program**; save.
3. **Log in to…**, under **Chat program**, opens the program's own login in a terminal (the one chosen for
   assistants, else any that's installed). If you're logged in
   to it on the server already, skip this.

A program that's on the server already is found by itself, and only has to be chosen. Claude Code and
Codex also need an adapter, `claude-agent-acp` and `codex-acp`: **Install** gets it for you. **Another
command…** takes any program that speaks the [Agent Client Protocol](https://agentclientprotocol.com).

It needs no key: WebDE gives it one that ends with the program. It uses the program's own login and
plan, which WebDE never sees. Tried so far with Claude Code.

You can also ask from the app menu: type it into the search and choose **Ask**. That begins a new
conversation.

**What installing does.** These are other companies' programs, with their own terms, and aren't part of
WebDE. The list comes from the Agent Client Protocol's
[registry](https://agentclientprotocol.com/registry), and is only loaded when you look for programs.
Each is kept in a folder of its own in `~/.local/share/webde/agents/` (`$XDG_DATA_HOME`), without
root. A download that doesn't match the registry's checksum is refused. WebDE never updates one by
itself: look for programs again, and **Update** is there if there's another version. **Remove**
deletes the program, but not its own login and settings.

- Codex, Copilot CLI and Gemini CLI come from npm, which checks what it loads itself. They need Node.js
  on the server; without it, WebDE says so.
- On NixOS, downloaded programs only run with [nix-ld](https://github.com/nix-community/nix-ld)
  (`programs.nix-ld.enable`). Without it, WebDE says after the download that the program doesn't start,
  and deletes it again. Add its package from nixpkgs to your configuration instead.

**What it asks first.** The first time it wants to use apps in WebDE, it asks in the conversation; you
can allow that once or for the whole conversation. Starting a command through WebDE is asked about each
time. Everything else, such as reading files, changing them and running commands, follows the program's
own rules: if you've told Claude Code not to ask, it doesn't ask here either.

**Where it works.** In a session of its own, called Assistant; **Watch** opens that. Under **Works
in** you can choose the session you're in, which it asks for there first. Files it looks for from
**Chat folder**, your Documents folder unless you change it.

**Conversations** are the same in every browser, and go on without one. Each is a file in
`~/.local/share/webde/conversations/` (`$XDG_DATA_HOME`) that only you can read. **Delete conversation**
removes WebDE's copy; the program may keep its own notes. After a restart of the server, a conversation
goes on if the program can do that. Otherwise it can only be read, and so can one held with another
program than the one chosen now.

If it can't start or isn't logged in, the conversation says so. More of what the program
itself reported is in the [log](logs.md), at the `debug` level.

## What it can't do

- Hear sound, or use the microphone and the camera.
- Use WebDE's own windows, such as Settings: it only sees apps. Its key opens nothing else of WebDE's.
- Read a window other than as a picture, so small text costs it a closer look.
