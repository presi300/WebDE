<!-- covers: docs/guide/other-devices.md -->

# Open WebDE like an app

WebDE can have its own icon and window, without tabs and an address bar.

| You use | Do this |
|---|---|
| **Chrome or Edge** | Go to **Settings → System**, and use **Install WebDE as an app**. |
| **iPhone or iPad** | In Safari, tap **Share**, and then **Add to Home Screen**. Log in there once more, with a pairing code. |
| **Safari on a Mac** | Choose **File**, and then **Add to Dock**. |
| **Firefox** | This isn't possible. |

<details>
<summary>Chrome or Edge only offer a shortcut</summary>

They only install apps from addresses whose certificate they trust. WebDE makes its own certificate, which they don't know.
You get a trusted one with Tailscale: go to **Settings → Remote access**, and follow the steps there. Then open WebDE's new
address, and install it from there.

</details>

## More room for your windows

In the app's title bar, Chrome and Edge show a small arrow. Click it, and WebDE uses that space too. Drag an empty part of
the bar to move the window.

## If the server is off

The app still opens, and tells you so. It goes on by itself when the server is back.

For developers: [other devices in detail](../../docs/guide/other-devices.md).
