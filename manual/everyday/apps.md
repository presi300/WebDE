<!-- covers: docs/guide/desktop.md, docs/guide/sessions.md -->

# Start and switch apps

## Start an app

Click **Apps** in the bar, or press **Super** (the Windows key). Type a few letters, and press **Enter**.

![The list of apps, with a search field and categories](../images/app-menu.webp)

You don't need the exact name: "browser" or "photos" finds the right app too. The apps you start most often are at the
top, under **Frequent**.

To keep an app at hand, right-click it. You can pin it to the bar, or choose **Add to the desktop**.

<details>
<summary>More that the search can do</summary>

- **Run a command:** type it, such as `htop`, and choose to run it.
- **Open WebDE's own windows,** such as Settings or the system monitor.
- **Ask your assistant,** if you've [set up the chat](../assistants/use.md#chat-in-webde).
- **Move with the keyboard:** the arrows go through the list, Tab to the categories, Shift+F10 opens an app's menu, and
  Escape closes it all.

</details>

## Switch between apps

The bar shows an icon for each open app. Click one to bring it to the front. Point at it to see its windows.

![Two windows of the file manager, shown above its icon in the bar](../images/task-preview.webp)

| On an icon | You get |
|---|---|
| click | the app's window, or a choice if it has several |
| click again | the window minimized |
| middle-click | another window of the app |
| right-click | everything else: pin it, close it, or its own actions |

<details>
<summary>Show a button with a title for each window instead</summary>

Right-click the bar, choose **Edit bars and widgets…**, and turn on **Separate windows** for the taskbar. **Show window titles** is next to it.

</details>

## Apps in the background

Some apps go on without a window, such as chat programs. Their icons are in the bar too, near the clock. Click one to
open the app, or right-click for its menu.

To see everything that runs, open **Quick settings** and click **Running apps**. You can show, close or end each app
there.

## An app is stuck

1. Open **Apps**, and start the **System monitor**.
2. Choose the app, and click **End task**.
3. If that doesn't help, right-click it and choose **Force quit**. What you hadn't saved is lost. Other apps aren't
   affected.

![The system monitor, with three apps and their use of the processor, memory and disk](../images/system-monitor.webp)

<details>
<summary>What else the system monitor shows</summary>

- **Processes:** how much of the processor, memory and disk each app uses. Click a column to sort by it. **Other users**
  adds the programs of other people on the server.
- **Performance:** graphs of the processor, memory, disks, network, graphics card and WebDE's own connection.
- **Sessions:** the same for each of your desktops, and where it's open.

You can only end programs of your own user, and not WebDE itself.

</details>

## An app is already open somewhere else

If you start an app that's open in another session, WebDE asks what you want: go to it there, move it here, or open a
second one. To move it, WebDE closes it there and starts it again here, so save your work first.

Browsers, VS Code and Steam can only run once. If one is open on the server's own screen, WebDE offers to close it there
and open it here.

<details>
<summary>Start apps together with each new session</summary>

Go to **Settings → Apps**, and add them under **Apps to start**.

</details>
