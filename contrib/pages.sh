#!/bin/sh
# What's on GitHub Pages, in target/pages: the website (web/packages/site), the documentation
# (book.toml) in docs/, and for each of its pages a redirect from where it was before the website
# took its place. Run inside `nix develop`, with the address if it's another:
#   nix develop -c ./contrib/pages.sh [https://…/]
# .github/workflows/docs.yml puts it online (docs/RELEASING.md).
set -e
cd "$(dirname "$0")/.."
address=${1:-https://presi300.github.io/WebDE/}
address=${address%/}/
path=/${address#*://*/}
out=target/pages

[ -d web/node_modules ] || (cd web && npm ci --silent --no-audit --no-fund)
(cd web && WEBDE_SITE_URL=$address npm run build --silent -w @webde/site)
MDBOOK_OUTPUT__HTML__SITE_URL=${path}docs/ mdbook build

rm -rf target/pages
mkdir -p $out
cp -r web/packages/site/dist/. $out/
cp -r target/book $out/docs
# Pages shows the one at the top, whatever is missing.
cp $out/docs/404.html $out/404.html
touch $out/.nojekyll

(cd $out/docs && find . -name '*.html') | sed 's|^\./||' | while read -r page; do
    # (index.html is the website now.)
    case $page in index.html | 404.html | toc.html) continue ;; esac
    [ ! -e "$out/$page" ] || { echo "the website and the documentation both have $page" >&2; exit 1; }
    mkdir -p "$out/$(dirname "$page")"
    to=${address}docs/$page
    # (The script keeps the heading in the address.)
    cat > "$out/$page" <<END
<!DOCTYPE html>
<html lang="en">
<meta charset="utf-8">
<title>Moved</title>
<link rel="canonical" href="$to">
<script>location.replace('$to' + location.search + location.hash)</script>
<noscript><meta http-equiv="refresh" content="0; url=$to"></noscript>
<p>This page is now at <a href="$to">$to</a>.</p>
END
done
echo "$out: $(find $out -type f | wc -l) files, for $address"
