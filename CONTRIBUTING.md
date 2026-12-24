# Contributing to WebDE

Thank you for helping. Reports, fixes, documentation and trying WebDE on hardware nobody has tried
it on are all welcome.

## Without writing code

- **Something doesn't work?** See first whether it's a [known limitation](docs/guide/limitations.md),
  then open an issue. Settings → About → Logs → **Bug report** collects most of what's needed. Read it
  before you attach it: it has paths, app names and window titles in it.
- **An idea?** Open an issue that says what you'd like to do, not only what to add. What's planned
  already is in [future_work.md](future_work.md).
- **Try it on your hardware.** WebDE is developed on an AMD card. Reports about Intel, NVIDIA, phones,
  touch screens, controllers and the [kiosk](docs/guide/install.md#the-kiosk-webde-on-the-servers-own-screen)
  on a real screen help most, also when everything worked.

## Set up

You need Linux and [Nix](https://nixos.org/download) with flakes turned on. Nix brings everything else:
Rust, Node.js, FFmpeg and the apps the tests use.

```sh
git clone https://github.com/presi300/WebDE.git && cd WebDE
nix develop
```

Then start a WebDE of your own, with its own port and folders, so it stays apart from one you use:

```sh
WEBDE_LISTEN=127.0.0.1:18080 WEBDE_RUNTIME_DIR=/tmp/webde-dev/run \
  WEBDE_CONFIG=/tmp/webde-dev/config.toml cargo run --release
```

Open the login link it prints. The first build takes a few minutes.
[Development](docs/reference/development.md) has the rest: the page with hot reload, builds without the
page, fuzzing, and the GPU on systems other than NixOS.

## Find your way

| To change | Look in | Written in |
|---|---|---|
| the bars, menus, Settings, widgets | `web/packages/shell/` | TypeScript, React |
| how the page draws windows and sends input | `web/packages/client/` | TypeScript |
| logging in, the API, Tailscale, the system monitor | `src/server/`, `src/login/` | Rust |
| what apps can do: Wayland, X11, D-Bus, sound | `src/wayland/`, `src/services/`, `src/sound/` | Rust |
| how windows are encoded and sent | `src/picture/` | Rust |
| packages | `nix/`, `contrib/` | Nix, shell |
| the documentation | `docs/` | Markdown |

[ARCHITECTURE.md](docs/ARCHITECTURE.md) says how these fit together and what each file is for. For a
first change, its "Life of a key press" is a good way in: it follows one key through all the parts.

## Make a change

**Ask first if it's big.** For a new feature, a new dependency or a change to how something looks,
open an issue before you build it, so your work isn't in vain. Fixes don't need that.

Three rules surprise people:

- **Don't run `cargo fmt`.** The code isn't formatted with it, and your change would drown in the rest.
  Match the lines around yours.
- **`vendor/smithay` is a patched copy.** Read [vendor/README.md](vendor/README.md) before you touch it.
- **Tests and trials leave the machine as it was:** no changed volumes or settings, no files outside
  their own folders.

[CONVENTIONS.md](docs/CONVENTIONS.md) has the others: where a new file goes, settings, errors, comments.
For anything people see, [DESIGN.md](docs/DESIGN.md) says how the shell looks and words things.

Update the documentation in the same change. Each topic has one page; [the index](docs/README.md) says
which.

## Check it

```sh
./tests/all.sh                  # everything, inside `nix develop`
./tests/all.sh docs clippy      # only some of it
./tests/wire.sh -k clipboard    # the tests about one thing
```

The full run takes a while and uses your GPU. Tests that need one are skipped without it, and can
fail on systems other than NixOS. Some depend on timing: if one fails while the machine is busy, run it again alone.

A fixed bug gets a test that failed before, where that's possible. [tests/README.md](tests/README.md)
shows how to write one. Tests can't see how something looks or feels, so also try changes to the page
in a browser.

## Send it

1. Keep to one subject for each pull request, against `master`.
2. Describe a commit by what's different for people now: "X11 windows after a restart of Xwayland aren't
   left blank".
3. In the pull request, say what was wrong or missing, what you did, and what you tried it on (browser,
   GPU). Say what you didn't test, too. A picture helps if it's something you can see.
4. GitHub runs the checks, without a GPU.

WebDE is under the [AGPL](LICENSE), version 3 or later, and your contribution will be too. Only send
what you may give under that licence, and say where code you didn't write yourself comes from.

If you use a coding agent, [AGENTS.md](AGENTS.md) is written for it. Read and try out what it made
before you send it.
