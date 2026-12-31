#!/bin/sh
# The files for the AUR, once the release is published: a folder for each package, with its PKGBUILD
# and .SRCINFO, ready to be copied to a clone of the package's repository there:
#   contrib/arch/aur.sh [FOLDER]      (without: target/aur)
# Run it at the release's tag. PKGREL=2 for the second build of a version (docs/RELEASING.md).
set -eu
cd "$(dirname "$0")/../.."
to=${1:-target/aur}
mkdir -p "$to"
to=$(realpath "$to")
version=$(sed -n '/^\[package\]/,/^\[/s/^version = "\(.*\)"/\1/p' Cargo.toml)
again=
[ "${PKGREL:-1}" = 1 ] || again=-$PKGREL
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
page=https://github.com/presi300/WebDE
source=$work/webde-$version.tar.gz
built=$work/webde-$version-arch-x86_64$again.tar.zst
curl -fL --no-progress-meter -o "$source" "$page/archive/refs/tags/v$version.tar.gz"
curl -fL --no-progress-meter -o "$built" "$page/releases/download/v$version/$(basename "$built")"
contrib/arch/fill.sh webde-source "$to/webde-source" "$source"
contrib/arch/fill.sh webde-git "$to/webde-git"
contrib/arch/fill.sh webde-bin "$to/webde-bin" "$built"
docker run --rm -v "$to:/aur" -e OWNER="$(id -u):$(id -g)" archlinux:latest bash -euc '
    for package in /aur/webde-*; do
        cp -r "$package" /tmp/ && chown -R nobody "/tmp/${package##*/}" && cd "/tmp/${package##*/}"
        setpriv --reuid=nobody makepkg --printsrcinfo > /tmp/info
        install -m 644 /tmp/info "$package/.SRCINFO"
        chown "$OWNER" "$package/.SRCINFO"
    done'
echo "In $to:"
ls -A "$to"/webde-*
