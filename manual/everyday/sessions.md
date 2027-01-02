<!-- covers: docs/guide/sessions.md -->

# Keep several desktops

A **session** is a desktop with its own apps and windows. You can have several, for example one for work and one for
games. Each keeps running until you end it.

![The list of sessions, with one open and one in the background](../images/sessions.webp)

## Start another one, and switch

1. Click **Sessions** in the bar, and then **New session**.
2. To go back, click **Sessions** again, and choose the first one.

To give a session a name, click the three dots next to it, and then **Rename…**.

> [!TIP]
> Only need more room? Use several desktops in the same session instead: press **Super+W**, and click **+** at the top.

## Go on with another device

Open WebDE there, and choose the session. It moves to that device with everything in it. The first device shows a button
to bring it back.

A session is open in one place at a time. Windows that are too large for the new screen are made smaller.

## Close it, or end it

These two are different:

- **Close the browser tab,** and the session keeps running. Your apps are there when you come back.
- **End the session,** and its apps close. Click the three dots next to it, and then **End session…**. Save your work
  first.

## After a crash or a restart of the server

WebDE remembers which apps were open, and where. Look under **Sessions**: a stopped session is still in the list. Click
it, and its apps start again in their old places.

Apps bring back their contents themselves. A browser opens its tabs again, but a terminal starts empty, and text that you
hadn't saved may be lost.

**To have this done for you,** go to **Settings → Sessions**, and set **Restore sessions** to **Always**. With **Never**,
nothing is remembered.

## When the connection drops

Nothing is lost. The bar says "Connection lost", and the windows stay as you last saw them. WebDE connects again by
itself, for as long as it takes.

After five minutes or more, you get the list of sessions, and choose where to go on.

<details>
<summary>A session says "Not responding"</summary>

It has been stuck for more than five seconds. Wait a little, because it may recover. If it doesn't, end it from the list.

</details>

<details>
<summary>A session says "Runs an older version of WebDE"</summary>

You updated WebDE while it was open. It goes on as before. When it suits you, end it and start a new one.

</details>

<details>
<summary>My sessions end when I log out of the server</summary>

WebDE then runs as a part of your login. [Start it with the computer](../start/setup.md#5-start-webde-with-the-computer)
instead. Sessions that ended this way can be brought back from the list.

</details>

<details>
<summary>What's remembered, exactly</summary>

Every 10 seconds, WebDE notes how each app was started, and the place and size of its windows. After a restart, windows
that open within two minutes go back to their places. Sessions that you end yourself aren't remembered. If a session
crashes again within two minutes of being brought back, WebDE doesn't try a third time by itself.

</details>

For developers: [sessions in detail](../../docs/guide/sessions.md).
