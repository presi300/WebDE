# WebDE's client library

What a shell for [WebDE](https://github.com/presi300/WebDE) is built on. It talks to WebDE's server and
its sessions, draws app windows, sends them input, plays their sound and manages the windows. You
draw everything around them.

It doesn't need a framework. For React, there are hooks in `@webde/client/react`.

## Install

Download `webde-client-<version>.tgz` from [a release](https://github.com/presi300/WebDE/releases), then:

```sh
npm install ./webde-client-<version>.tgz
```

You need a bundler that handles CSS imports and workers. With Vite, keep its dev server from bundling
the library in advance, which would break the worker:

```ts
export default defineConfig({ optimizeDeps: { exclude: ['@webde/client'] } });
```

Use the library with the WebDE of the same version.

## Use

The best start is
[the example shell](https://github.com/presi300/WebDE/tree/master/web/examples/minimal-shell): a working
desktop in about 200 lines of TypeScript, with no framework. Outside the repository, change its
dependency to the file you downloaded.

[SHELLS.md](https://github.com/presi300/WebDE/blob/master/docs/SHELLS.md) explains what a shell does, the
window manager and its hooks, serving your shell with `--shell-dir`, and developing with hot reload.
You can use everything the package exports. The names can still change between versions.

## Licence

AGPL-3.0-or-later, like the rest of WebDE.
