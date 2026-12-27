# The website

`web/packages/site` is WebDE's showcase website. It's a WebDE desktop itself: the default shell, from
its own source, with the site's pages as windows. It needs no server, only a place for its files:
GitHub Pages, with the documentation ([RELEASING.md](../RELEASING.md#the-website-and-the-documentation)).

```sh
nix develop -c sh -c 'cd web && npm run dev -w @webde/site'     # with hot reload
nix develop -c sh -c 'cd web && npm run build -w @webde/site'   # into web/packages/site/dist/
nix develop -c ./tests/browser.sh --project site                # its tests
```

`contrib/pages.sh` builds the real thing, with `WEBDE_SITE_URL=https://…/` (where it will be): link
previews need the full address of their picture.

| File (in `web/packages/site/src/`, if not said) | What it does |
|---|---|
| `site.ts` | the site's apps: names, icons, window sizes, links |
| `pages.tsx`, `pages.css` | the pages in the windows: all of the site's text, and the ways to install (the compose file is `contrib/docker/compose.yaml`, without its comments) |
| `open.ts` | opens them, and those there at the start; `#install` in the address opens that page |
| `server.ts` | answers for the server and the session, in the page ([Without a server](../SHELLS.md#without-a-server)) |
| `start.ts` | the first lines: `server.ts`, then the shell |
| `plain.tsx`, `plain.css` | the plain version: one page to read, from the same pages |
| `plain-client.ts` | stands in for the client library while the plain version is drawn |
| `web/packages/site/vite.config.ts` | the build: what it replaces in the shell, and the plain version |
| `web/packages/site/public/` | pictures, the headings' font (Onest, under the [OFL](../../web/packages/site/public/fonts/OFL.txt)) |

## The plain version

It's in `index.html`, drawn as the site is built. Search engines read it, and it's shown without
JavaScript, if the script can't be loaded, and if the shell fails to draw.

## When the shell changes

The site changes with it. A few places in the shell are replaced by text as the site is built
(`swaps` in `vite.config.ts`): which settings it has, for example. If one of them is written
differently later, the build stops and says which: write the replacement for the new code. The
browser tests build the site, so they find this too.

A new kind of request to the server needs an answer in `server.ts` if the site can reach it. Without
one it gets a 404.
