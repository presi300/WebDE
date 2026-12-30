#!/bin/sh
# Builds the Arch package from the last commit in a clean container, installs it there and starts
# WebDE. Leaves the package in the folder given:
#   contrib/arch/check.sh dist
set -eu
mkdir -p "$1"
out=$(realpath "$1")
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
version=$(sed -n 's/^pkgver=//p' contrib/arch/PKGBUILD)
# In place of the release's archive: makepkg takes a file that's there already.
git archive --prefix="WebDE-$version/" -o "$work/webde-$version.tar.gz" HEAD
cp contrib/arch/PKGBUILD "$work/"
docker run --rm -v "$work:/in:ro" -v "$out:/out" -e OWNER="$(id -u):$(id -g)" archlinux:latest bash -euc '
    pacman -Syu --noconfirm --needed base-devel namcap >/tmp/pacman.log 2>&1 || { tail -20 /tmp/pacman.log; exit 1; }
    useradd --create-home tester
    echo "tester ALL=(ALL) NOPASSWD: /usr/bin/pacman" > /etc/sudoers.d/tester
    install -d -o tester /build
    install -o tester -m 644 /in/* /build/
    cd /build
    su tester -c "makepkg --syncdeps --noconfirm" >/tmp/build.log 2>&1 || { tail -60 /tmp/build.log; exit 1; }
    package=$(su tester -c "makepkg --packagelist" | grep -v -- -debug-)
    namcap PKGBUILD "$package" || true
    # As someone installs it: without what only the build needed.
    pacman -Rns --noconfirm cargo clang nodejs npm >/dev/null 2>&1 || true
    pacman -U --noconfirm "$package" | tail -3
    install -m 644 "$package" /out/ && chown "$OWNER" "/out/$(basename "$package")"
    webde --version
    ldd /usr/bin/webde | grep "not found" && exit 1
    install -d -o tester -m 700 /run/tester
    su tester -c "XDG_RUNTIME_DIR=/run/tester webde" >/tmp/webde.log 2>&1 &
    for _ in $(seq 50); do
        curl -fs -o /dev/null http://127.0.0.1:8080/api/ping && { echo "WebDE answers"; exit 0; }
        sleep 0.2
    done
    cat /tmp/webde.log
    echo "WebDE did not answer"
    exit 1
'
