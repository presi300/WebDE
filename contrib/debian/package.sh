#!/bin/sh
# Packs a built webde as a .deb. Run by the Dockerfile next to this, inside the distribution the
# package is for (what it depends on is worked out from the libraries installed there):
#   contrib/debian/package.sh BINARY OUTPUT_FOLDER
set -eu
binary=$(realpath "$1")
mkdir -p "$2"
out=$(realpath "$2")
cd "$(dirname "$0")/../.."

. /etc/os-release
arch=$(dpkg --print-architecture)
version=$(sed -n '/^\[package\]/,/^\[/s/^version = "\(.*\)"/\1/p' Cargo.toml)
# 1.0.0-rc.1 comes before 1.0.0: Debian writes that with a ~. The distribution's part lets an
# upgrade of the distribution bring its own build.
deb_version="$(echo "$version" | sed 's/-/~/')-1~$ID$VERSION_ID"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
root=$work/root
install -Dm755 "$binary" "$root/usr/bin/webde"
strip --strip-unneeded "$root/usr/bin/webde"
install -Dm644 contrib/webde@.service "$root/usr/lib/systemd/system/webde@.service"
install -Dm644 contrib/webde.service "$root/usr/lib/systemd/user/webde.service"
install -Dm755 contrib/webde-session "$root/usr/bin/webde-session"
sed -i '1s|.*|#!/bin/bash|' "$root/usr/bin/webde-session"
install -Dm644 contrib/webde.desktop "$root/usr/share/wayland-sessions/webde.desktop"
install -Dm644 contrib/60-webde-uinput.rules "$root/usr/lib/udev/rules.d/60-webde-uinput.rules"
mkdir -p "$root/usr/share/man/man1"
"$binary" --man | gzip -9n > "$root/usr/share/man/man1/webde.1.gz"
doc=$root/usr/share/doc/webde
mkdir -p "$doc"
{
    echo "WebDE"
    echo
    echo "Under the GNU Affero General Public License, version 3 or (at your option) any later version:"
    echo
    cat LICENSE
    echo
    "$binary" --licences
} > "$doc/copyright"

# The libraries it's linked to. dpkg-shlibdeps wants a source package around it.
mkdir "$work/debian"
echo "Source: webde" > "$work/debian/control"
libs=$(cd "$work" && dpkg-shlibdeps -O "$root/usr/bin/webde" | sed -n 's/^shlibs:Depends=//p')

mkdir "$root/DEBIAN"
# Beyond the libraries: EGL is loaded at run time, the rest are programs WebDE starts. sway,
# grim and a browser show it on the machine's own screen (webde-session); Ubuntu has no chromium
# package, only a snap, and apt passes over what it doesn't have.
cat > "$root/DEBIAN/control" <<EOF
Package: webde
Version: $deb_version
Architecture: $arch
Maintainer: The WebDE project <noreply@invalid>
Installed-Size: $(du -sk "$root/usr" | cut -f1)
Depends: $libs, libegl1, xwayland, dbus-bin, dbus-daemon, pulseaudio-utils, fontconfig, curl
Recommends: libgl1-mesa-dri, va-driver-all, pipewire-pulse | pulseaudio, wireplumber, polkitd, xdg-desktop-portal, xdg-desktop-portal-gtk, sway, grim, chromium | google-chrome-stable
Section: x11
Priority: optional
Description: Linux desktop used from a web browser
 WebDE runs Linux apps on this machine and shows them in a browser tab on any
 device. The whole desktop (windows, taskbar, menus, settings) is a web page.
EOF
install -m755 contrib/debian/postinst "$root/DEBIAN/postinst"

file="$out/webde-$version-$ID$VERSION_ID-$arch.deb"
dpkg-deb --root-owner-group --build "$root" "$file"
dpkg-deb --info "$file"
