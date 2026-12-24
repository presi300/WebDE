# AI assistants

An AI assistant, such as Claude Code, can open apps in WebDE, see their windows, click and type. For
example, it can try out a program that it's writing, or do something in an app for you. Assistants
connect using [MCP](https://modelcontextprotocol.io), which many of them support. You can also chat
with one in WebDE itself.

Access for assistants is off by default.

## Before you add one

**Assistants have the same access as you.** The apps that an assistant opens run as your user and
can access all your files. The assistant works in a session of its own, which keeps it away from
your windows, but this isn't a sandbox. A web page or document that it reads can also try to
manipulate it. Only add assistants that you trust.

What an assistant sees, including pictures of windows and the clipboard if it reads it, is sent to
the company that runs it.

## Add an assistant

1. In Settings → Assistants, turn on **Let assistants use WebDE** and save.
2. Enter a name for the assistant, click **Add an assistant**, and enter the WebDE password.
3. Copy what WebDE shows. It contains the assistant's key, which isn't shown again. For Claude Code,
   it's a command to run in a terminal on the server. For other assistants, it's an entry for their
   list of MCP servers.

Then ask the assistant to do something, such as "Open the text editor in WebDE and write a shopping
list."

If the assistant runs on another device, replace the address in the command with the one shown below
it. WebDE only accepts keys from other devices over HTTPS, and the device must trust WebDE's
certificate. [Tailscale](vpn.md#the-certificate) can provide a trusted one. Assistants that run on a
website, such as connectors on Claude.ai, aren't supported yet.

To end an assistant's access immediately, click **Remove**. An assistant is also removed if it isn't
used for 90 days. You can change this with **Remove unused assistants after**.

### Instructions

Use **Instructions** for what every assistant should know before you ask it anything, such as how to
answer, where to save files and what to leave alone.

- The chat program receives them as a system prompt, in addition to its own. If it doesn't support
  this, they're added before your first message.
- Other assistants receive them when they connect, together with WebDE's own instructions. How
  closely an assistant follows them is up to the assistant.

Conversations that have already started keep the instructions they started with.

### Preferred apps

Under **Preferred apps**, you can choose the web browser, music player and other apps that
assistants use. If you ask an assistant to "open the browser", it then opens the one you chose. You
can still ask for another app by name.

These choices don't affect links that you open in apps. The terminal you choose is also used for
[terminal apps](limitations.md#sessions-and-windows) that you start from the app menu. Assistants
and conversations that are already running may only notice a change the next time they look for an
app.

## Watch it, and hold it up

When an assistant opens its first app, WebDE starts a session with the assistant's name. It's in the
list of sessions with your own, and you can open it to watch. The assistant keeps working when
nobody is watching. Each assistant can have up to four sessions.

While an assistant uses the session you're viewing, the bar shows this. Click there to see its
recent actions, and to control it:

- **Pause** tells the assistant to wait. **Resume** lets it continue.
- **Stop** keeps the assistant from seeing or doing anything in the session until you choose
  **Resume**. Its apps stay open.

A marker with the assistant's name shows where it last pointed. You share one pointer and one
keyboard with it. When you click or type, the assistant waits until you've been inactive for 5
seconds. You can change this with **Pause while you work**.

## In your own session

By default, an assistant can only use its own sessions. To let it use yours too, choose **My
sessions too, after asking** next to its name.

WebDE then asks you in the session before the assistant can use it. If you allow it, the assistant
can see every window in that session until you stop it, or until it hasn't done anything for 15
minutes. If you choose **Don’t allow**, it can't ask again for 5 minutes.

## Chat with one in WebDE

You can chat with an assistant in WebDE itself, in the **Assistant** window (in the app menu) and in
a [widget](desktop.md#desktop-icons-and-widgets). An agent program on the server provides the
answers. It can use apps like any other assistant, and can also read your files and run commands on
the server.

1. In Settings → Assistants, turn on **Let assistants use WebDE**.
2. Under **Install chat programs**, click **Show available programs**, and then **Install** next to
   Claude Code, Codex, Copilot CLI, Gemini CLI, Goose or OpenCode. Enter the WebDE password, which
   is required because the program runs with your permissions. After the installation, the program
   is selected under **Chat program**. Save your changes.
3. Click **Log in to…** under **Chat program**. The program's own login opens in a terminal. Skip
   this step if you're already logged in to the program on the server.

To start a new conversation from the app menu, type your question in the search field and choose
**Ask**.

The chat doesn't need a key. WebDE creates one for the program, which is only valid while the
program runs. The program uses its own login and plan, which WebDE has no access to. So far, the
chat has been tested with Claude Code.

### Programs you already have

WebDE finds supported programs that are already installed on the server, so you only need to choose
one. Claude Code and Codex also need an adapter (`claude-agent-acp` and `codex-acp`), which
**Install** adds for you.

To use another program that supports the [Agent Client Protocol](https://agentclientprotocol.com),
choose **Another command…**.

### What installing does

These programs come from other companies, have their own terms, and aren't part of WebDE.

- The list comes from the Agent Client Protocol's
  [registry](https://agentclientprotocol.com/registry). WebDE only loads it when you look for
  programs.
- Each program is installed in its own folder in `~/.local/share/webde/agents/` (`$XDG_DATA_HOME`),
  without root access.
- WebDE rejects a download that doesn't match the registry's checksum. Codex, Copilot CLI and Gemini
  CLI come from npm, which checks its downloads itself. They require Node.js on the server, and
  WebDE tells you if it's missing.
- Programs aren't updated automatically. Check for programs again, and click **Update** if a new
  version is available.
- **Remove** deletes the program, but not its login and settings.

On NixOS, downloaded programs only run with [nix-ld](https://github.com/nix-community/nix-ld)
(`programs.nix-ld.enable`). Without it, WebDE tells you after the download that the program doesn't
start, and deletes it again. You can add the program's nixpkgs package to your configuration
instead.

### What it asks first

- **Using apps in WebDE:** the program asks in the conversation the first time. You can allow this
  once, or for the whole conversation.
- **Starting a command through WebDE:** the program asks every time.
- **Everything else,** such as reading or changing files and running commands itself, follows the
  program's own rules. If you've told Claude Code not to ask, it doesn't ask here either.

### Where it works

The chat uses a session of its own, called Assistant. Click **Watch** to open it. Under **Works
in**, you can choose your current session instead. The program asks there before it uses it.

The program looks for files in the **Chat folder**, which is your Documents folder unless you change
it.

### Conversations

Conversations are the same in every browser, and continue when no browser is open. Each one is
stored as a file in `~/.local/share/webde/conversations/` (`$XDG_DATA_HOME`) that only you can read.
**Delete conversation** deletes WebDE's copy, but the program may keep its own records.

After the server restarts, you can continue a conversation if the program supports this. Otherwise,
you can only read it. The same applies to conversations with a program other than the one that's
currently selected.

### If it doesn't work

If the program can't start or isn't logged in, the conversation tells you. For more of what the
program reported, see the [log](logs.md) at the `debug` level.

## What it can't do

These limits apply to what an assistant can do through WebDE:

- It can't hear sound, or use the microphone or the camera.
- It can't use WebDE's own windows, such as Settings. It only sees apps, and its key doesn't give
  access to anything else in WebDE.
- It only sees a window as a picture, so it has to look more closely to read small text.
