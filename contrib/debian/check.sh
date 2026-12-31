#!/bin/sh
# Installs a .deb in a clean container of its distribution, as a user would, and starts WebDE:
#   contrib/debian/check.sh debian:trixie dist/webde-1.0.0-beta.1-debian13-amd64.deb
set -eu
deb=$(realpath "$2")
docker run --rm -v "$deb:/webde.deb:ro" "$1" sh -euc '
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    apt-get install -y -qq --no-install-recommends /webde.deb curl >/tmp/apt.log 2>&1 || { cat /tmp/apt.log; exit 1; }
    webde --version
    useradd --create-home tester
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
