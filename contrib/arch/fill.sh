#!/bin/sh
# One of the PKGBUILDs here with its version and checksum, as it goes to the AUR:
#   contrib/arch/fill.sh PACKAGE FOLDER [FILE]
# FILE: what it downloads (the release's source, or the build of it). The version is Cargo.toml's.
# PKGREL: for webde-bin, 2 for the second build of a version, and so on (contrib/arch/check.sh).
set -eu
here=$(dirname "$0")
version=$(sed -n '/^\[package\]/,/^\[/s/^version = "\(.*\)"/\1/p' "$here/../../Cargo.toml")
sum='' file=''
if [ $# -gt 2 ]; then
    sum=$(sha256sum "$3" | cut -d' ' -f1)
    file=$(basename "$3")
fi
mkdir -p "$2"
sed "s/@VERSION@/$version/; s/@PKGVER@/$(echo "$version" | sed 's/-//')/; s/@PKGREL@/${PKGREL:-1}/; s/@SHA256@/$sum/; s/@FILE@/$file/" \
    "$here/$1/PKGBUILD" > "$2/PKGBUILD"
