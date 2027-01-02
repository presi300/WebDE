<!-- covers: docs/guide/assistants.md -->

# Use an AI assistant

An assistant such as Claude Code can open apps in WebDE, look at their windows, click and type. It can do something in an app
for you, or try out a program it's writing. You can watch, and stop it at any time.

This is off until you turn it on.

> [!WARNING]
> **An assistant can do what you can.** The apps it opens can read and change all your files. What it sees is sent to the
> company that runs it, and a web page it reads could try to trick it. Only add assistants that you trust.

There are two ways. You can use both.

## Chat in WebDE

The assistant gets its own window in WebDE, called **Assistant**.

1. Go to **Settings → Assistants**, and turn on **Let assistants use WebDE**.
2. Under **Install chat programs**, click **Show available programs**, and then **Install** next to one of them. Enter your
   WebDE password, and save.
3. Click **Log in to…**. The program's own login opens in a terminal. You need an account with its maker.
4. Open **Assistant** from your apps, and ask something.

You can also type a question into the search of **Apps**, and choose **Ask**.

So far, this has been tested with Claude Code. Codex, Copilot CLI, Gemini CLI, Goose and OpenCode are offered too.

<details>
<summary>The program is installed already</summary>

WebDE finds it. Choose it under **Chat program**. Claude Code and Codex need a small addition, which **Install** adds.

For a program that isn't in the list, choose **Another command…**. It has to support the
[Agent Client Protocol](https://agentclientprotocol.com).

</details>

<details>
<summary>On NixOS, the program doesn't start</summary>

Downloaded programs need `programs.nix-ld.enable = true;` in your configuration. Or install the program from nixpkgs, and
choose it under **Chat program**.

</details>

## Connect an assistant you already use

This is for assistants that run elsewhere, such as Claude Code in a terminal. They need to support
[MCP](https://modelcontextprotocol.io), and most do.

1. Go to **Settings → Assistants**, and turn on **Let assistants use WebDE**. Save.
2. Under **Added assistants**, enter a name, click **Add an assistant**, and enter your WebDE password.
3. Copy what appears. For Claude Code, it's a command to run in a terminal on the server. The key in it isn't shown again.

Then ask for something, such as "Open the text editor in WebDE, and write a shopping list."

<details>
<summary>The assistant runs on another device</summary>

Use the address shown below the command. The device has to trust WebDE's certificate, for example the one you get with
Tailscale. Assistants that run on a website can't connect yet.

</details>

## Watch it, and stop it

An assistant works in a session of its own, away from your windows. You find it in the list of sessions, with its name. Open
it to watch.

While you do, the bar shows that an assistant is there. Click it to see what it did, and for two buttons:

- **Pause** makes it wait.
- **Stop** keeps it from seeing or doing anything, until you choose **Resume**.

When you click or type there yourself, the assistant waits until you've been still for five seconds.

**To take its access away for good,** click **Remove** next to it under **Settings → Assistants**.

## Tell it what it should always know

- **Instructions** are for things such as where to save files, or what to leave alone.
- **Preferred apps** says which browser, music player and other apps it should use.

<details>
<summary>Let it use my own session</summary>

Next to its name, choose **My sessions too, after asking**. WebDE then asks you each time. If you agree, it sees every window
there, until you stop it or it has done nothing for 15 minutes.

</details>

<details>
<summary>What the chat asks me first</summary>

It asks before it uses apps in WebDE, which you can allow for the whole conversation, and each time before it starts a command
through WebDE. Reading or changing files follows the program's own rules. If you've told it not to ask, it doesn't.

It starts in your Documents folder. Change that under **Chat folder**.

</details>

<details>
<summary>Where conversations and programs are kept</summary>

Conversations are on the server, in `~/.local/share/webde/conversations/`, where only you can read them. They're the same in
every browser. The program may keep a copy of its own.

Installed programs are in `~/.local/share/webde/agents/`. They don't update themselves: show the available programs again, and
click **Update**. They come from their makers, with their own terms, and aren't part of WebDE.

</details>

<details>
<summary>What it can't do</summary>

- It can't hear sound, or use the microphone and camera.
- It can't use WebDE's own windows, such as Settings.
- It sees windows as pictures, so small text takes it longer.
- An assistant that hasn't been used for 90 days is removed. Change that under **Remove unused assistants after**.

</details>

For developers: [assistants in detail](../../docs/guide/assistants.md).
