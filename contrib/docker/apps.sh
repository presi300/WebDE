#!/bin/sh
# The container's apps, as root (installed as webde-apps):
#   webde-apps install    installs what's in WEBDE_APPS and WEBDE_FLATPAKS, and the packages that were
#                         installed with apt in the container before this one. start.sh runs it.
#   webde-apps remember   writes down which packages were installed with apt, for the next container.
#                         apt runs it after each change (apt.conf).
#   webde-apps sandbox    whether Flatpak's sandbox works in this container.
# Flatpaks need no writing down: they're in the volume themselves.
set -eu

# In the volume: the packages someone installed with apt. (Not those in WEBDE_APPS: one that's taken
# off that list is gone with the next container.)
kept=/home/webde/.config/webde/container-apps
# In the container: the packages the image came with, those in WEBDE_APPS, and those in $kept that
# aren't back yet.
came_with=/run/webde-apps-came-with
listed=/run/webde-apps-listed
missing=/run/webde-apps-missing

installed() { [ "$(dpkg-query -W -f '${db:Status-Status}' "$1" 2>/dev/null)" = installed ]; }

# The names on stdin that could be packages or Flatpaks: nothing that's taken for an option.
names() {
    tr -s ' \t' '\n' | while read -r name; do
        case $name in
            '') ;;
            -* | *[!A-Za-z0-9.+:_-]*) echo "“$name” isn't the name of an app" >&2 ;;
            *) echo "$name" ;;
        esac
    done
}

# What's in $kept. Only a file that root wrote: the folder is webde's, and an app could put one there
# to have packages installed without the password for sudo.
read_kept() {
    [ -f "$kept" ] || return 0
    exec 3< "$kept"
    if [ "$(stat -L -c %u /dev/fd/3)" = 0 ]; then names <&3; else echo "$kept isn't root's: not used" >&2; fi
    exec 3<&-
}

remember() {
    # (While an image is built from this one, no container has started: those packages are the image's.)
    [ -f "$came_with" ] || return 0
    webde-user mkdir -p "$(dirname "$kept")"
    new=$(mktemp "$kept.XXXXXX")
    {
        apt-mark showmanual | sort -u | comm -23 - "$came_with" | comm -23 - "$listed"
        cat "$missing"
    } | sort -u > "$new"
    chmod 644 "$new"
    mv -T "$new" "$kept"
}

install_packages() {
    wanted=$(sort -u "$listed" "$missing" | while read -r app; do installed "$app" || echo "$app"; done)
    [ -n "$wanted" ] || return 0
    echo "Installing apps:" $wanted
    export DEBIAN_FRONTEND=noninteractive
    # (Stopped while installing, it has to finish that first.)
    dpkg --configure -a || true
    apt-get update -q || true
    # One at a time: a name that's wrong doesn't keep the others from being installed. It waits while
    # someone else uses apt.
    for app in $wanted; do
        if apt-get install -y -q -o DPkg::Lock::Timeout=600 "$app"; then
            echo "Installed $app"
            # It's back: from now on, it's forgotten when someone removes it.
            { grep -vxF -e "$app" "$missing" || true; } > "$missing.new"
            mv "$missing.new" "$missing"
        else
            echo "Couldn't install $app: see above" >&2
        fi
    done
    rm -rf /var/lib/apt/lists/*
}

sandbox() { webde-user bwrap --ro-bind / / --unshare-user --unshare-pid --proc /proc --dev /dev true 2>/dev/null; }

install_flatpaks() {
    if ! sandbox; then
        [ -z "${WEBDE_FLATPAKS:-}" ] || echo "WEBDE_FLATPAKS: Flatpaks don't work with this container's security options. The guide says which they need" >&2
        return 0
    fi
    # For webde alone, which puts them in the volume.
    webde-user flatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo \
        || { echo "Couldn't add Flathub: see above" >&2; return 0; }
    for app in $(echo "${WEBDE_FLATPAKS:-}" | names); do
        ! webde-user flatpak info --user "$app" >/dev/null 2>&1 || continue
        echo "Installing the Flatpak $app"
        if webde-user flatpak install --user -y --noninteractive flathub "$app"; then
            echo "Installed $app"
        else
            echo "Couldn't install $app: see above" >&2
        fi
    done
}

case ${1:-} in
    install)
        [ -f "$came_with" ] || apt-mark showmanual | sort -u > "$came_with"
        echo "${WEBDE_APPS:-}" | names | sort -u > "$listed"
        read_kept | sort -u | while read -r app; do installed "$app" || echo "$app"; done > "$missing"
        install_packages
        install_flatpaks
        ;;
    remember) remember ;;
    sandbox) sandbox ;;
    *) echo "usage: webde-apps install | remember | sandbox" >&2; exit 2 ;;
esac
