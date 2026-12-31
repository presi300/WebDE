#!/bin/sh
# Puts a built webde and what belongs to it where a package has them:
#   contrib/install.sh BINARY ROOT
# For the packages other than Nix's (contrib/debian/package.sh, contrib/arch/).
set -eu
binary=$(realpath "$1")
root=$2
cd "$(dirname "$0")"
install -Dm755 "$binary" "$root/usr/bin/webde"
install -Dm755 webde-session "$root/usr/bin/webde-session"
sed -i '1s|.*|#!/bin/bash|' "$root/usr/bin/webde-session"
install -Dm644 webde@.service "$root/usr/lib/systemd/system/webde@.service"
install -Dm644 webde.service "$root/usr/lib/systemd/user/webde.service"
install -Dm644 webde.desktop "$root/usr/share/wayland-sessions/webde.desktop"
install -Dm644 60-webde-uinput.rules "$root/usr/lib/udev/rules.d/60-webde-uinput.rules"
install -d "$root/usr/share/man/man1"
"$binary" --man | gzip -9n > "$root/usr/share/man/man1/webde.1.gz"
