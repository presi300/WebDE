# WebDE's default shell

The desktop you see in [WebDE](https://github.com/presi300/WebDE): bars, menus, windows, widgets and
Settings. It's a web page, made with React and Vite. WebDE has it built in, so you only need this
package to change it, or to serve it separately.

The package is `webde-shell-<version>.tar.gz` in [a release](https://github.com/presi300/WebDE/releases).
Use it with the WebDE of the same version.

## Serve it

`dist/` is the shell, already built. Tell WebDE to use it instead of its own:

```sh
webde --shell-dir path/to/webde-shell/dist
```

WebDE built without a shell (`webde-server` in the flake) needs this.

## Change it

```sh
npm install
npm run build
```

This builds `src/` into `dist/`. The two libraries it's made with come along in `packages/`: the
client library (`@webde/client`) and the components (`@webde/kit`).

For hot reload, run a WebDE of your own on a spare port, not the one you use, and point the dev server
at it:

```sh
WEBDE_DEV_TARGET=127.0.0.1:18080 npm run dev
```

## Read more

- [ARCHITECTURE.md](https://github.com/presi300/WebDE/blob/master/docs/ARCHITECTURE.md#web-client): what each
  file does.
- [SHELLS.md](https://github.com/presi300/WebDE/blob/master/docs/SHELLS.md): how a shell works with WebDE,
  and [running one without a server](https://github.com/presi300/WebDE/blob/master/docs/SHELLS.md#without-a-server),
  for a demo or a website.
- [DESIGN.md](https://github.com/presi300/WebDE/blob/master/docs/DESIGN.md) and
  [COMPONENTS.md](https://github.com/presi300/WebDE/blob/master/docs/COMPONENTS.md): how it should look, and
  what it's made of.

## Licence

AGPL-3.0-or-later, like the rest of WebDE.
