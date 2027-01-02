<!-- covers: docs/guide/logging-in.md -->

# Log in, lock and log out devices

You don't log in to WebDE with a user name. Instead, you let in each device once, and it stays logged in.
The password only unlocks it again when you haven't used it for a while.

| Your device is | What you see | What you need |
|---|---|---|
| **new** | "Log in to WebDE" | a link or a pairing code |
| **logged in** | your desktop | nothing |
| **locked** | a clock and a password field | your WebDE password |

So someone who finds out your password still can't get in from a device of their own.

## Let in a new device

On a device that's already logged in:

{{#include ../parts/add-device.md}}

**Can't scan or open the link?** Open WebDE's address on the new device, and type in the pairing code
instead.

![The login page of a new device, with a pairing code typed in](../images/pairing-code.webp)

The link and the code work once between them, for 10 minutes.

<details>
<summary>If no device is logged in</summary>

Use a terminal on the server. For a browser on the server itself, run this, and open the link it prints:

```sh
webde --login-link
```

For any other device, run this. It prints a link and a pairing code:

```sh
webde --login-link --device "My phone"
```

If WebDE runs in Docker, put `docker compose exec webde` in front of these commands.

</details>

<details>
<summary>If WebDE asks you to log in at a new address</summary>

To your browser, each address of the server is a different website, so the login doesn't carry over. The
page offers to log you in from the address you used before. Accept, and confirm it there.

</details>

## Unlock a device

A device locks when you haven't used it for 14 days. Enter your WebDE password to go on where you left
off. Your apps kept running all the time.

![A locked device, with a clock and a field for the password](../images/locked.webp)

After five wrong passwords, the device is logged out, and has to be let in again.

**To lock a device sooner or later,** go to **Settings → Devices & login**, and click **Edit** next to it.
You can choose from 5 minutes to 90 days. WebDE asks for the password first.

## Lost a device?

Go to **Settings → Devices & login** on another one, and click **Log out** next to the lost device. It
loses access immediately. What was open on it keeps running on the server.

![The list of devices, each with the buttons Edit and Log out](../images/devices.webp)

## Change your password

Go to **Settings → Devices & login**, and then to **WebDE password**. All your other devices lock, and
need the new password.

**Forgot it?** In a terminal on the server, run `webde --set-password`.

<details>
<summary>If the password is in the server's configuration</summary>

Then that one counts, and you can't change it in Settings. Change it where it's set:

- **NixOS:** the file that `services.webde.passwordFile` names.
- **Docker:** `WEBDE_PASSWORD` in the `.env` file.
- **`config.toml`:** `password_file`, or `password_hash` with a hash from `webde --hash-password`.

If WebDE can't read it, for example because the file is gone, locked devices stay locked until you fix
that.

</details>

## Stay safe

> [!WARNING]
> Never open WebDE to the internet, for example by forwarding a port in your router. Anyone who gets in
> can use your apps and files. To reach it from outside, use a VPN such as Tailscale.

- **Check the address** before you click through a certificate warning. It should be your server's.
- **Log out devices** that you've sold, lent or no longer use.
- **Apps aren't kept out.** The password protects you from other people and devices. Apps that you run in
  WebDE can read your files, as on any desktop.

<details>
<summary>How WebDE protects your logins</summary>

- **Stolen logins stop working.** Each device's login is renewed about once a day. If someone uses an old
  copy, WebDE logs the device out. A copy that's used all the time isn't noticed, so log out a device you
  don't trust.
- **Guessing doesn't work.** There are about 2^59 pairing codes, and 30 attempts a minute for each
  address. Passwords are limited across all devices together.
- **Nothing is stored in the open.** The server only keeps hashes of passwords and logins, in files that
  only you can read.
- **Other websites can't reach in.** They can't embed WebDE, or send it requests with your login.

</details>

<details>
<summary>The server's own screen (the kiosk)</summary>

It logs itself in, but asks for the password each time it starts, and after 10 minutes without input. It's
never logged out after wrong passwords. You have to wait longer after each one instead.

</details>

<details>
<summary>Login services</summary>

WebDE can also leave the login to a service with passkeys or one-time codes. The one planned for this,
WebDE-auth, isn't available yet.

Once you have one: under **Settings → Devices & login**, click **Pair a login service**, and enter the code in the service. Your
browsers then show a button for it. Such a login lasts 12 hours. **Unpair** ends it for everyone who came in that way.

</details>

For developers and security reviewers: [logging in, in detail](../../docs/guide/logging-in.md).
