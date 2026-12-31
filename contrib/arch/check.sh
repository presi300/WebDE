#!/bin/sh
# Builds an Arch package from the last commit in a clean container, installs it there and starts WebDE:
#   contrib/arch/check.sh webde-source dist
#   contrib/arch/check.sh webde-git
#   contrib/arch/check.sh webde-bin dist
# webde-source leaves its build in the folder given: what a release has for webde-bin, which takes it
# from there, and leaves its package, which people without the AUR install. PKGREL=2 for the second build of a version (docs/RELEASING.md).
set -eu
package=$1
[ $# -lt 2 ] || { mkdir -p "$2"; out=$(realpath "$2"); }
cd "$(dirname "$0")/../.."
version=$(sed -n '/^\[package\]/,/^\[/s/^version = "\(.*\)"/\1/p' Cargo.toml)
again=
[ "${PKGREL:-1}" = 1 ] || again=-$PKGREL
built=webde-$version-arch-x86_64$again.tar.zst
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
# In place of what it would download: makepkg takes a file that's there already.
case $package in
webde-source)
    file=$work/webde-$version.tar.gz
    git archive --prefix="WebDE-$version/" -o "$file" HEAD
    contrib/arch/fill.sh "$package" "$work" "$file"
    ;;
webde-bin)
    file=$work/$built
    cp "$out/$built" "$file"
    contrib/arch/fill.sh "$package" "$work" "$file"
    ;;
webde-git)
    git clone --quiet --bare . "$work/webde.git"
    contrib/arch/fill.sh "$package" "$work"
    sed -i 's|^source=.*|source=("webde::git+file:///build/webde.git")|' "$work/PKGBUILD"
    ;;
esac
cp contrib/arch/in-container.sh "$work/"
mkdir "$work/out"
docker run --rm -v "$work:/in:ro" -v "$work/out:/out" -e OWNER="$(id -u):$(id -g)" archlinux:latest bash /in/in-container.sh "$package" "$built"
case $package in
webde-source) [ -z "${out:-}" ] || cp "$work/out/$built" "$out/" ;;
webde-bin) cp "$work"/out/webde-bin-*.pkg.tar.zst "$out/" ;;
esac
