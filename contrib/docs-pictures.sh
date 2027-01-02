#!/bin/sh
# Takes the documentation's pictures again (manual/images/), after the desktop's look changes. They're
# of a WebDE of their own, with an empty home folder and a few KDE apps, so nothing of yours is in
# them. What's in each picture: tests/browser/pictures/docs.spec.ts. Run inside `nix develop`:
#   nix develop -c ./contrib/docs-pictures.sh            all of them
#   nix develop -c ./contrib/docs-pictures.sh app-menu   one
set -e
cd "$(dirname "$0")/.."
./tests/build.sh

shares= bins=
for package in kdePackages.dolphin kdePackages.kate kdePackages.kcalc kdePackages.gwenview kdePackages.okular kdePackages.breeze-icons kdePackages.breeze kdePackages.kpat hicolor-icon-theme qrencode; do
    for path in $(nix build --inputs-from . --no-link --print-out-paths "nixpkgs#$package"); do
        shares="$shares${shares:+:}$path/share"
        bins="$bins$path/bin:"
    done
done
webp=$(nix build --inputs-from . --no-link --print-out-paths nixpkgs#libwebp | head -n 1)
raw=$(mktemp -d)
trap 'rm -r "${raw:?}"' EXIT

cd tests/browser
# (The others are kept if one can't be taken.)
failed=0
CHROMIUM=$(command -v chromium) PATH=$bins$PATH XDG_DATA_DIRS=$shares PICTURES=$raw \
    npx playwright test --config pictures/config.ts ${1:+-g "$1"} || failed=1
for picture in "$raw"/*.png; do
    "$webp/bin/cwebp" -quiet -q 82 "$picture" -o "../../manual/images/$(basename "$picture" .png).webp"
done
ls -l ../../manual/images
exit $failed
