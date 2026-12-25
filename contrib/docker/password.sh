#!/bin/sh
# Turns the password on stdin into what WebDE keeps of it (an Argon2id hash). Run as webde by
# start.sh. The hash is kept in the volume and used again while the password is the same: with another
# one at each start, WebDE would take the password for a new one, and lock every device.
set -eu
umask 077
kept=/home/webde/.config/webde/container-password
IFS= read -r password || [ -n "$password" ]
# crypt(3) of the password, to compare it with the one before. (Not as an argument: `ps` shows those.)
crypted() { printf '%s' "$password" | perl -e 'local $/; print crypt(<STDIN>, $ARGV[0]) // ""' "$1"; }

if [ -f "$kept" ]; then
    { read -r check && read -r hash; } < "$kept" || check=
    if [ -n "$check" ] && [ "$(crypted "$check")" = "$check" ]; then
        echo "$hash"
        exit 0
    fi
fi
hash=$(printf '%s\n' "$password" | webde --hash-password)
salt=$(head -c 12 /dev/urandom | base64 | tr '+=' './')
mkdir -p "$(dirname "$kept")"
printf '%s\n%s\n' "$(crypted "\$6\$$salt\$")" "$hash" > "$kept.new"
mv "$kept.new" "$kept"
echo "$hash"
