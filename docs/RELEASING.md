# CI and releases

What GitHub does by itself for WebDE (checks, the documentation's website, packages, releases, the
copy on Codeberg), how to set it up once, and how to make a release.

The workflows (`.github/workflows/`) only call what's in the project, so everything they do can be
done on your own machine too, [as below](#doing-it-on-your-own-machine).

## Making a release

1. Set the new version in `Cargo.toml` (`version = "0.2.0"`), run `cargo check` so `Cargo.lock`
   follows, and commit both. For the first real release, also take the test version's tag off the
   image in `contrib/docker/compose.yaml`. Write the notes in
   `.github/release-notes/`, in a file named after the version (`0.2.0.md`).
2. Push the commit, then a tag with the same version:

   ```sh
   git push
   git tag v0.2.0 && git push origin v0.2.0
   ```

3. Wait for the **Release** workflow (the repository's Actions tab). It runs every check, builds and
   tries out the packages (the `.deb`s, and the shell, its components and the client library for other
   projects), and leaves a **draft release** with them attached. Nobody but you sees it.
4. Open the draft under Releases. Read the notes (without a file for them, GitHub filled in the merged
   pull requests: rewrite those), and try a package if you like.
5. **Publish** it. That makes the Docker image public too, a few minutes later.

`v0.2.0-rc.1` (with the same version in `Cargo.toml`) makes a pre-release: the Docker tag `latest`
stays where it was.

**If something fails** before the draft exists, nothing has been published. Fix it, then move the tag:

```sh
git push --delete origin v0.2.0 && git tag -d v0.2.0
git tag v0.2.0 && git push origin v0.2.0
```

Once a release is published, leave its tag alone and make a new version: people may have it already.

## The Arch package (AUR)

`contrib/arch/PKGBUILD` builds WebDE from a release's source, so its tag has to be there first. By
hand, on an Arch system or in its container, after the release is published:

1. Set `pkgver` to the new version and `pkgrel` to 1. (`pkgver` takes no hyphens: only real releases go
   to the AUR.)
2. Run `updpkgsums` in that folder, which fills in the checksum, then `contrib/arch/check.sh dist`.
3. Commit it. Copy it to a clone of `ssh://aur@aur.archlinux.org/webde.git`, run
   `makepkg --printsrcinfo > .SRCINFO` there, and commit and push both files.

When Arch gets a new major version of FFmpeg, WebDE has to be built again: raise `pkgrel` and publish
it the same way, so that people's AUR helpers rebuild it.

## What runs when

| Workflow | When | What it does |
|---|---|---|
| **Checks** (`checks.yml`) | each push to `master` or `main`, each pull request | all of `tests/all.sh`, in three groups side by side; the Nix packages; the NixOS module in a virtual machine |
| **Packages** (`packages.yml`) | pushes to `master` or `main` and pull requests that change the program or the packages; each release; by hand | builds the `.deb`s, installs each in a clean container and starts WebDE; the same for the Docker image |
| **Audit** (`audit.yml`) | every week; a change to a lock file; by hand | looks for known security holes in the dependencies (`tests/audit.sh`) |
| **Release** (`release.yml`) | a tag `v…` | Checks and Packages, packs the web client's parts (`web/pack.sh`), then the draft release |
| **Docker image** (`image.yml`) | a release is published | makes the image from the release's `.deb`, puts it on `ghcr.io` |
| **Website** (`docs.yml`) | a push to `master` or `main` that changes `docs/` or `web/`; by hand | builds [the website and the documentation](#the-website-and-the-documentation), puts them on GitHub Pages |
| **Mirror to Codeberg** (`mirror.yml`) | each push to `master` or `main`; a release is published | copies the branch, or the release's tag, to Codeberg |

Any of the first two and Website can be started by hand: Actions → the workflow → Run workflow.

### What CI can't check

GitHub's machines have no GPU, so the tests that need one skip themselves: run `tests/all.sh` on a
machine with a GPU before a release. The login
screen and the kiosk are only tried in a virtual machine with NixOS, drawn without a GPU. Nothing tests
NVIDIA, the kiosk on a real screen, or the login screen of Debian and Ubuntu: after changing
`contrib/webde-session`, install the `.deb` on one with a desktop and log in to WebDE there.

## Setting it up

Once, in the repository on GitHub. None of it is needed for a release.

1. **The website:** Settings → Pages → Source: **GitHub Actions**. Then run the Website workflow once.
2. **The Nix cache,** so people with Nix download WebDE instead of compiling it:
   - make a cache on [cachix.org](https://www.cachix.org) (free for open source, 5 GB), and in it a
     token that can write;
   - in Settings → Secrets and variables → Actions, add the variable `CACHIX_CACHE` (the cache's
     name) and the secret `CACHIX_AUTH_TOKEN`;
   - tell people about it in [the installation guide](guide/nixos.md#1-add-the-download-cache):
     its name and public key.
3. **Codeberg:**
   - make an empty repository there, and a token that can write to repositories (Settings →
     Applications);
   - on GitHub, add the variable `CODEBERG_REPO` (`name/webde`) and the secret `CODEBERG_TOKEN`.

   Turn off pull requests on Codeberg, or merge them on GitHub: a commit made only there stops the
   mirror (it never overwrites). Releases' files stay on GitHub; the tags are copied.
4. **The Docker image** is private after the first release: on its page (your profile → Packages →
   webde → Package settings), change the visibility to public.

If the repository moves, its address is in `README.md`, `book.toml`, `docs/guide/install.md`, `docs/guide/nixos.md`,
`docs/guide/docker.md` (`ghcr.io/…`, in small letters) and Settings → About (`SOURCE` in
`web/packages/shell/src/components/settings/system.tsx`).

## Doing it on your own machine

The packages need Docker, nothing else.

| To | Run |
|---|---|
| run every check | `nix develop -c ./tests/all.sh` |
| run some of them, by name | `nix develop -c ./tests/all.sh docs clippy` |
| run them as CI does: its dev shell, and the sound server and D-Bus a login would have | `nix develop .#ci -c ./tests/as-login.sh ./tests/all.sh wire` |
| build a `.deb`, into `dist/` | `docker build -f contrib/debian/Dockerfile --build-arg BASE=debian:trixie -o dist .` |
| try it out | `contrib/debian/check.sh debian:trixie dist/webde-*-debian13-amd64.deb` |
| build the Arch package from the last commit, into `dist/`, and try it out | `contrib/arch/check.sh dist` |
| build the Docker image, from the `.deb` in `dist/` | `docker build -f contrib/docker/Dockerfile -t webde .` |
| try it out | `contrib/docker/check.sh webde` |
| pack the shell, its components and the client library, into `target/web-packages/` | `nix develop -c ./web/pack.sh` |
| try them out | `nix develop -c ./tests/packages.sh` |
| read the documentation while writing | `nix develop -c mdbook serve` |
| put together all of GitHub Pages, in `target/pages/` | `nix develop -c ./contrib/pages.sh` |

## The website and the documentation

GitHub Pages has both, at <https://presi300.github.io/WebDE/>: [the website](reference/website.md), and
the documentation in `docs/` there. `contrib/pages.sh` puts them together. The documentation was at the
top before, so each of its pages has a redirect there.

To have them somewhere else, give the script the address, and put `target/pages/` there:
`nix develop -c ./contrib/pages.sh https://webde.example.org/`. A domain of your own also works with
GitHub Pages (Settings → Pages → Custom domain); the workflow then uses it by itself.

[mdBook](https://rust-lang.github.io/mdBook/) makes the documentation from `docs/`, set up in `book.toml`.

- A new page needs a line in `docs/SUMMARY.md` (the website's table of contents) as well as in
  [the index](README.md). `tests/docs.py` says so if one is missing.
- Links are written as for GitHub. `contrib/book-links.py` points those that leave `docs/` (to the
  tests, say) at the repository.

## Changing the packages

- **Another distribution's `.deb`:** its Docker image in the list `base` in `packages.yml`. It needs
  FFmpeg 7.1 or newer, which rules out Ubuntu 24.04. There's one `.deb` per distribution
  because the binary only runs with the FFmpeg version it was built with.
- **What the `.deb` depends on:** libraries are worked out by themselves; programs WebDE starts are
  listed in `contrib/debian/package.sh`; those only the kiosk needs are recommended,
  so a server can go without.
- **The licences of the libraries** built in are collected by the build itself (`build/licences.rs`, and
  `web/packages/shell/vite.config.ts` for the page), from what's really linked: `webde --licences`,
  Settings → About, and the `.deb`'s `copyright`. The build fails if a new library names a licence whose
  text it doesn't bring, until there's a text for it. Code of others copied into WebDE's own needs its
  notice added there by hand.
- **Newer Rust:** `RUST` in `contrib/debian/Dockerfile`. The Nix build has the one of `flake.lock`.
- **The actions the workflows use** are pinned to exact commits, so a changed tag can't slip code
  into a release. Dependabot suggests updates each month (`.github/dependabot.yml`).

**ARM** isn't built here. The Arch package allows it (`aarch64`, for Arch Linux ARM), but nobody has
tried it yet. **There's no AppImage:** it would have to
bring FFmpeg and Xwayland but use the machine's own GPU drivers, and couldn't set up the service or
access for controllers.
