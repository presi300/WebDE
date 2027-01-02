# CI and releases

What GitHub does by itself for WebDE (checks, the documentation's website, packages, releases, the
copy on Codeberg), how to set it up once, and how to make a release.

The workflows (`.github/workflows/`) only call what's in the project, so everything they do can be
done on your own machine too, [as below](#doing-it-on-your-own-machine).

## Making a release

1. Set the new [version](#versions) in `Cargo.toml` (`version = "1.0.0-beta.2"`), run `cargo check` so
   `Cargo.lock` follows, and commit both. Write the notes in `.github/release-notes/`, in a file named
   after the version (`1.0.0-beta.2.md`).
2. Push the commit, then a tag with the same version:

   ```sh
   git push
   git tag v1.0.0-beta.2 && git push origin v1.0.0-beta.2
   ```

3. Wait for the **Release** workflow (the repository's Actions tab). It runs every check, builds and
   tries out the packages (the `.deb`s, the build for Arch, and the shell, its components and the client library for other
   projects), and leaves a **draft release** with them attached. Nobody but you sees it.
4. Open the draft under Releases. Read the notes (without a file for them, GitHub filled in the merged
   pull requests: rewrite those), and try a package if you like.
5. **Publish** it. That makes the Docker image public too, a few minutes later.
6. Once WebDE is in the AUR, update [the Arch packages](#the-arch-packages) there.

**If something fails** before the draft exists, nothing has been published. Fix it, then move the tag:

```sh
git push --delete origin v1.0.0-beta.2 && git tag -d v1.0.0-beta.2
git tag v1.0.0-beta.2 && git push origin v1.0.0-beta.2
```

Once a release is published, leave its tag alone and make a new version: people may have it already.

## Versions

`Cargo.toml` has the version, and everything else takes it from there.

- **Before 1.0.0:** `1.0.0-beta.1`, `1.0.0-beta.2` and so on, a new number for each release. If you want
  a last trial, `1.0.0-rc.1`. The Release workflow refuses other forms, as some package manager would
  sort them wrongly.
- **After that:** `1.0.1` for fixes, `1.1.0` for new features, `2.0.0` when people have to change
  something of theirs. Betas can come before each (`1.1.0-beta.1`).

Two package formats don't allow the hyphen: Debian's own version field has `1.0.0~beta.1`, and Arch has
`1.0.0beta.1`. Which commit a build is from isn't in the version. `webde --version` says it.

A beta is a pre-release on GitHub. The Docker tag `beta` is always the newest release, and `latest` the
newest one that isn't a pre-release: when 1.0.0 is out, put `latest` in `contrib/docker/compose.yaml`
and `docs/guide/docker.md`.

## The Arch packages

There are three: `webde-bin`, `webde-source` and `webde-git`. Their `PKGBUILD`s are in `contrib/arch/`,
without the version and the checksums. Each release has `webde-bin` as a package to install, and the
filled-in `PKGBUILD`s of the other two. (The `…-arch-x86_64.tar.zst` is what `webde-bin` is made of.)

**They aren't in the AUR yet:** it takes no new accounts (December 2026). Once it does, make the three
packages there, and change what the README, `manual/start/setup.md` and `docs/guide/install.md` say about Arch.
For each release, after it's published, at its tag:

1. Run `contrib/arch/aur.sh`. It needs Docker, and leaves a folder for each package in `target/aur/`.
2. Copy both files of each (`PKGBUILD` and `.SRCINFO`) to a clone of the package's repository, such as
   `ssh://aur@aur.archlinux.org/webde-bin.git`. Commit and push them. `webde-git` only needs this when
   its `PKGBUILD` has changed.

WebDE only runs with the major version of FFmpeg that it was built with. The **Arch** workflow checks each
week that the newest release's build still runs, and fails if it doesn't. Then:

1. Start that workflow by hand with the release's tag. It attaches a second build to the release,
   and people can install its `webde-bin`.
2. Once WebDE is in the AUR, run `PKGREL=2 contrib/arch/aur.sh` at that tag, and publish `webde-bin` as
   above. For a third build,
   use 3 in both places.
3. In `webde-source`, raise `pkgrel` too, so that AUR helpers compile it again.

## What runs when

| Workflow | When | What it does |
|---|---|---|
| **Checks** (`checks.yml`) | each push to `master` or `main`, each pull request | all of `tests/all.sh`, in three groups side by side; the unit and wire tests on ARM; the Nix packages, for x86 and ARM; the NixOS module in a virtual machine |
| **Packages** (`packages.yml`) | pushes to `master` or `main` and pull requests that change the program or the packages; each release; by hand | builds the `.deb`s (x86 and ARM) and the Arch packages (x86), installs each in a clean container and starts WebDE; the same for the Docker image |
| **Audit** (`audit.yml`) | every week; a change to a lock file; by hand | looks for known security holes in the dependencies (`tests/audit.sh`) |
| **Release** (`release.yml`) | a tag `v…` | Checks and Packages, packs the web client's parts (`web/pack.sh`), then the draft release |
| **Docker image** (`image.yml`) | a release is published | makes the image from the release's `.deb`s, for x86 and ARM, puts it on `ghcr.io` |
| **Arch** (`arch.yml`) | every week; by hand | checks that the newest release's build for Arch [still runs](#the-arch-packages); by hand with a tag, builds it again |
| **Website** (`docs.yml`) | a push to `master` or `main` that changes `docs/` or `web/`; by hand | builds [the website and the documentation](#the-website-and-the-documentation), puts them on GitHub Pages |
| **Mirror to Codeberg** (`mirror.yml`) | each push to `master` or `main`; a release is published | copies the branch, or the release's tag, to Codeberg |

Any of the first two and Website can be started by hand: Actions → the workflow → Run workflow.

### What CI can't check

GitHub's machines have no GPU, so the tests that need one skip themselves: run `tests/all.sh` on a
machine with a GPU before a release. On ARM, the browser tests, the NixOS module and the Arch packages
aren't tried at all (Arch has no Docker image for it). The login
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
| build an Arch package from the last commit and try it out | `contrib/arch/check.sh webde-git` |
| the same for a release's build, into `dist/`, and `webde-bin` made of it | `contrib/arch/check.sh webde-source dist && contrib/arch/check.sh webde-bin dist` |
| build the Docker image, from the `.deb` in `dist/` | `docker build -f contrib/docker/Dockerfile -t webde .` |
| try it out | `contrib/docker/check.sh webde` |
| pack the shell, its components and the client library, into `target/web-packages/` | `nix develop -c ./web/pack.sh` |
| try them out | `nix develop -c ./tests/packages.sh` |
| read the documentation while writing | `nix develop -c mdbook serve` |
| put together all of GitHub Pages, in `target/pages/` | `nix develop -c ./contrib/pages.sh` |

## The website and the documentation

GitHub Pages has both, at <https://presi300.github.io/WebDE/>: [the website](reference/website.md), and
the manual (`manual/`) in `docs/` there. `contrib/pages.sh` puts them together. The documentation was at the
top before, so each of its pages has a redirect there.

To have them somewhere else, give the script the address, and put `target/pages/` there:
`nix develop -c ./contrib/pages.sh https://webde.example.org/`. A domain of your own also works with
GitHub Pages (Settings → Pages → Custom domain); the workflow then uses it by itself.

[mdBook](https://rust-lang.github.io/mdBook/) makes the manual's pages from `manual/`, set up in `book.toml`.
The files in `docs/` are only on GitHub.

- A new page needs a line in `manual/SUMMARY.md`, the website's table of contents. `tests/docs.py` says so if
  it's missing.
- If a page moves or goes, add a redirect from its old address in `book.toml`. Release notes and other websites
  link to it. The pages that were on the website before it had a manual of its own are there already.
- Links are written as for GitHub. `contrib/book-links.py` points those that leave `manual/` (to
  `docs/`, say) at the repository.

## Changing the packages

- **Another distribution's `.deb`:** its Docker image in the list `base` in `packages.yml`. It needs
  FFmpeg 7.1 or newer, which rules out Ubuntu 24.04. There's one `.deb` per distribution
  because the binary only runs with the FFmpeg version it was built with.
- **Which files a package has:** `contrib/install.sh`, for the `.deb` and the Arch packages. Nix has its
  own list (`nix/package.nix`, `nix/session.nix`).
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

**There's no AppImage:** it would have to bring FFmpeg and Xwayland but use the machine's own GPU
drivers, and couldn't set up the service or access for controllers.
