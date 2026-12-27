#!/bin/sh
# The packages of web/pack.sh work without this repository: the shell's source
# builds, and so does the example in the components' README. Without the
# network: their own dependencies come from web/node_modules.
set -e
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -r "$work"' EXIT
# What a command says only matters when it fails.
quietly() { said=$("$@" 2>&1) || { echo "$said"; return 1; }; }
quietly ./web/pack.sh "$work/packed"

# libraries FOLDER PACKAGE…: what `npm install` would put there: the libraries,
# and of web/node_modules only what they and these packages ask for (copied:
# through a link, they'd find the rest of it too).
libraries() {
    mkdir -p "$1/node_modules/@webde"
    node -e '
        const fs = require("fs"), path = require("path"), [to, ...todo] = process.argv.slice(1);
        const all = JSON.parse(fs.readFileSync("web/package-lock.json")).packages, seen = new Set();
        while (todo.length) {
            const name = todo.pop(), p = all[`node_modules/${name}`];
            if (!p || p.link || seen.has(name)) continue;
            seen.add(name);
            const peers = Object.keys(p.peerDependencies ?? {}).filter((x) => !p.peerDependenciesMeta?.[x]?.optional);
            todo.push(...Object.keys({ ...p.dependencies, ...p.optionalDependencies }), ...peers);
            const from = path.resolve("web/node_modules", name), at = path.join(to, "node_modules", name);
            if (!fs.existsSync(from)) continue; // (for another system)
            fs.cpSync(from, at, { recursive: true });
        }
    ' "$@"
    cp -r web/node_modules/.bin "$1/node_modules/"
    for lib in kit client; do
        mkdir "$1/node_modules/@webde/$lib"
        tar -xzf "$work/packed/webde-$lib-"*.tgz -C "$1/node_modules/@webde/$lib" --strip-components=1
    done
}

mkdir "$work/shell" "$work/kit"
tar -xzf "$work/packed/webde-shell-"*.tar.gz -C "$work/shell" --strip-components=1
# shellcheck disable=SC2046 # a word per package
libraries "$work/shell" $(node -p 'const p = require(process.argv[1]); Object.keys({ ...p.dependencies, ...p.devDependencies }).join(" ")' "$work/shell/package.json") react react-dom lucide-react
rm -r "$work/shell/dist"
(cd "$work/shell" && quietly npm run build --silent)
[ -f "$work/shell/dist/index.html" ]
grep -q '@webde/kit' "$work/shell/dist/licences.txt"
echo "   the shell builds"

libraries "$work/kit" react react-dom lucide-react @types/react @types/react-dom typescript vite
sed -n '/^```tsx$/,/^```$/{/^```/!p}' web/packages/kit/README.md > "$work/kit/main.tsx"
[ -s "$work/kit/main.tsx" ]
echo '<!DOCTYPE html><html lang="en"><title>Kit</title><div id="root"></div><script type="module" src="/main.tsx"></script></html>' > "$work/kit/index.html"
sed 's/"noEmit": true,/&/; s/"types": \[\]/"types": ["vite\/client"]/; $d' web/tsconfig.base.json > "$work/kit/tsconfig.json"
echo ', "include": ["main.tsx"] }' >> "$work/kit/tsconfig.json"
(cd "$work/kit" && quietly node_modules/.bin/tsc && quietly node_modules/.bin/vite build --logLevel error)
[ -f "$work/kit/dist/index.html" ]
echo "   the components' example builds"
# (To look at them: KEEP=folder.)
[ -z "$KEEP" ] || cp -r "$work/packed" "$work/kit/dist" "$KEEP"
