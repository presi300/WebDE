#!/bin/bash
# check.sh's part inside the container: builds the PKGBUILD in /in, installs the package as someone
# would, and starts WebDE. Leaves the package in /out, and what's in it, under the name given.
set -euo pipefail
package=$1 built=$2
quietly() { "$@" >/tmp/log 2>&1 || { tail -60 /tmp/log; exit 1; }; }
quietly pacman -Syu --noconfirm --needed base-devel git namcap
useradd --create-home tester
echo "tester ALL=(ALL) NOPASSWD: /usr/bin/pacman" > /etc/sudoers.d/tester
cp -r /in /build
rm -r /build/out
chown -R tester: /build
cd /build
quietly su tester -c "makepkg --syncdeps --noconfirm"
file=$(su tester -c "makepkg --packagelist" | grep -v -- -debug-)
namcap PKGBUILD "$file" || true
# As someone installs it: without what only the build needed.
pacman -Rns --noconfirm cargo clang nodejs npm >/dev/null 2>&1 || true
pacman -U --noconfirm "$file" | tail -3
pacman -Qi "$package" | grep -E '^(Version|Depends On)'
webde --version
if ldd /usr/bin/webde | grep "not found"; then exit 1; fi
# (The user service too: package lists get out of step.)
[ -f /usr/lib/systemd/user/webde.service ]
bsdtar -cf - --format=gnutar --uid 0 --gid 0 --include 'usr/*' @"$file" | zstd -q -19 -T0 -o "/out/$built"
cp "$file" /out/
chown "$OWNER" /out/*
install -d -o tester -m 700 /run/tester
su tester -c "XDG_RUNTIME_DIR=/run/tester webde" >/tmp/webde.log 2>&1 &
for _ in $(seq 50); do
    curl -fs -o /dev/null http://127.0.0.1:8080/api/ping && { echo "WebDE answers"; exit 0; }
    sleep 0.2
done
cat /tmp/webde.log
echo "WebDE did not answer"
exit 1
