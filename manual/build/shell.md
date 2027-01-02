<!-- covers: docs/SHELLS.md -->

# Build a shell of your own

The **shell** is everything around your apps: bars, menus, window frames, Settings. It's a web page. If you can make one, you can
make a desktop, and WebDE runs it in place of its own.

You need to know some JavaScript or TypeScript. A library does the hard part: the connection, the pictures of the windows, the
keyboard, sound and logging in.

## Start with the example

It's a whole desktop in about 200 lines, without a framework. You need Node.js and Git.

1. Get WebDE's source, and build the example:

   ```sh
   git clone https://github.com/presi300/WebDE
   cd WebDE/web
   npm ci
   npm run build -w minimal-shell
   ```

2. Start WebDE with it:

   ```sh
   webde --shell-dir examples/minimal-shell/dist
   ```

3. Open WebDE. Your desktop now has nothing but windows and a small bar.
4. Change something in `web/examples/minimal-shell/src`, build it again, and reload the page.

To go back to WebDE's own shell, start it without the option.

## What your shell has to do

1. **Ask who's there.** The library says whether the browser is logged in, locked or new.
2. **Show a session.** List those that run, or start one.
3. **Give it a place.** You pass the library an element of your page. Its size is the apps' screen.
4. **Draw the windows.** For each one, you make a frame, and the library puts the app's picture into it.
5. **Act on clicks.** Moving, closing and maximizing are one call each.

Everything else is up to you: a bar at the side, tiles in place of windows, or a single app in full screen.

## Use WebDE's own building blocks

- **The components** (`@webde/kit`) are the buttons, menus and dialogs of WebDE's shell, for React. They work without WebDE too.
- **The shell itself** (`@webde/shell`) shows how each thing is done.

They aren't on npm yet. The [releases](https://github.com/presi300/WebDE/releases) have them as packages, so that your shell can be a
project of its own.

> [!NOTE]
> The library still changes from one version to the next. Expect to adjust your shell after an update.

## Read on

- [Building a shell, in detail](../../docs/SHELLS.md): each step with its calls
- [The components](../../docs/COMPONENTS.md)
- [The example's source](../../web/examples/minimal-shell)
