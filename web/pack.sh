#!/bin/sh
# Packs the web client's parts for people who want one of them without WebDE's
# repository: the components (@webde/kit), the client library (@webde/client)
# and the default shell, as source and built. They're attached to each release
# (docs/RELEASING.md). Run inside `nix develop`:
#   nix develop -c ./web/pack.sh [folder]      (without: target/web-packages)
# tests/packages.sh builds something from each.
set -e
cd "$(dirname "$0")/.."
mkdir -p "${1:-target/web-packages}"
out=$(cd "${1:-target/web-packages}" && pwd)
version=$(sed -n '/^\[package\]/,/^\[/s/^version = "\(.*\)"/\1/p' Cargo.toml)
work=$(mktemp -d)
trap 'rm -r "$work"' EXIT
cd web
[ -d node_modules ] || npm ci --silent --no-audit --no-fund
export PATH="$PWD/node_modules/.bin:$PATH"

# A library: JavaScript and types in dist/, and what isn't TypeScript as it is.
library() {
    from=packages/$1
    to=$work/$1
    tsc -p "$from" --noEmit false --declaration --rootDir "$from/src" --outDir "$to/dist"
    find "$to/dist" -name '*.test.*' -delete
    (cd "$from/src" && find . \( -name '*.css' -o -name '*.js' \) -exec cp --parents {} "$to/dist" \;)
    cp "$from/README.md" ../LICENSE "$to"
    VERSION=$version node -e '
        const [from, to] = process.argv.slice(1);
        const p = JSON.parse(require("fs").readFileSync(from));
        const built = (f) => f.replace("./src/", "./dist/");
        for (const [name, file] of Object.entries(p.exports)) {
            p.exports[name] = file.endsWith(".ts")
                ? { types: built(file).replace(/ts$/, "d.ts"), default: built(file).replace(/ts$/, "js") } : built(file);
        }
        const { private: _, scripts, devDependencies, ...rest } = p;
        const repository = { type: "git", url: "git+https://github.com/presi300/WebDE.git", directory: `web/${from.replace("/package.json", "")}` };
        const all = { ...rest, version: process.env.VERSION, repository, files: ["dist"] };
        require("fs").writeFileSync(to, JSON.stringify(all, null, 2) + "\n");
    ' "$from/package.json" "$to/package.json"
    (cd "$to" && npm pack --silent --pack-destination "$out" >/dev/null)
}
library kit
library client

# The shell: a project of its own, with the two libraries beside it.
name=webde-shell-$version
to=$work/$name
npm run build --silent
mkdir -p "$to/packages"
(cd packages/shell && cp -r README.md index.html vite.config.ts public src dist "$to")
find "$to/src" -name '*.test.ts' -delete
cp ../LICENSE "$to"
cp "$out/webde-kit-$version.tgz" "$out/webde-client-$version.tgz" "$to/packages"
VERSION=$version node -e '
    const fs = require("fs"), to = process.argv[1], read = (f) => JSON.parse(fs.readFileSync(f));
    const write = (f, what) => fs.writeFileSync(`${to}/${f}`, JSON.stringify(what, null, 2) + "\n");
    const p = read("packages/shell/package.json"), version = process.env.VERSION;
    for (const lib of ["client", "kit"]) p.dependencies[`@webde/${lib}`] = `file:packages/webde-${lib}-${version}.tgz`;
    write("package.json", { ...p, version });
    write("tsconfig.json", { ...read("tsconfig.base.json"), include: read("packages/shell/tsconfig.json").include });
' "$to"
tar -C "$work" --owner=0 --group=0 -czf "$out/$name.tar.gz" "$name"
echo "$out:"
ls "$out"
