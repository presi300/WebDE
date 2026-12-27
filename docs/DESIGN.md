# Designing WebDE's UI

How the default shell should look and behave, for anyone designing or restyling a screen.
[CONVENTIONS.md](CONVENTIONS.md) has the rules for building it (tokens, the kit,
overlays, Lucide icons). This file covers the choices those rules leave open: what goes
where, which colour means what, how a screen is laid out and worded.

Before designing, look at the kit's gallery (`#gallery` on the page) and the screen you're
changing in a browser, on your own WebDE (see AGENTS.md).

## What the shell is for

- **It's a desktop, and the apps are the point.** The shell frames them and gets out of the
  way: quiet surfaces, one accent, nothing that moves unless someone did something.
- **It lives in a browser tab first.** Everything works with a mouse, a touch screen and a
  keyboard in a normal tab. Kiosk-only polish comes last.
- **It's personal.** People pick the accent, light or dark, the corner radius, the text size
  and the wallpaper. A design has to hold up across all of them, not just the defaults.
- **It's honest about state.** A session that's connecting, slow, or gone says so in
  words, where the person is looking.

## Colour

All colours come from the kit's `tokens.css`. What each one is for:

| Token | Use it for | Not for |
|---|---|---|
| `--bg` | The page behind everything, when there's no wallpaper | Panels |
| `--surface`, `--surface-solid` | Bars, menus, popovers, dialogs | Content areas inside a window |
| `--surface-raised` | Something lifted inside a surface: a hovered card, a chip | Whole panels |
| `--surface-sunken` | Wells: fields, graph backgrounds, code, stat blocks | Buttons |
| `--window-bg` | A window's own content area | Shell chrome |
| `--titlebar`, `--titlebar-focused` | Title bars; focused takes more accent | Anything else |
| `--text`, `--text-weak` | Text, secondary text | `--text-disabled` for anything that isn't disabled |
| `--accent` | The one primary action in a view, selection, the focused window, the Apps button, on/off controls when on | Decoration, headings, large fills |
| `--accent-text` | Links and accent-coloured text and icons | Fills |
| `--accent-weak` | Behind selected rows, the active task icon | Hover (that's `--hover`) |
| `--ok`, `--warning`, `--critical` | State: connected, slow, failed; `--critical` also for destructive buttons | Category colours or decoration |

Rules:

- **One primary action per view.** If two things are both accent-filled, one of them is
  wrong.
- **State is never colour alone.** A coloured dot comes with words ("Connected", "Slow
  connection"), or a tooltip where space is tight.
- **Any accent must work.** Check a design with the default, a very light accent (a pale
  yellow) and a very dark one. `--on-accent` and `--accent-text` handle contrast, so use
  them instead of picking a text colour on the accent.
- **Both modes.** Every screen is checked in dark and in light (`:root.light`).
- **Any colour scheme.** A scheme sets these tokens from its sixteen colours (the kit's `theme.ts`), so a
  colour written into a screen stays wrong in all of them but WebDE's own.
- **Data colours** (graph series, heat tints in tables) use `--accent`, `--ok`,
  `--warning`, `--critical`. Series that must be told apart also differ in lightness, or
  use the kit `Graph`'s `tone: 'second'`.

## Type

- **One family**, set by Fonts & cursors → Font; the scale is the `--text-*` tokens, from the
  person's base size. Don't hard-code a family or a pixel size.
- **Two weights**: `--weight-normal` and `--weight-strong`. Hierarchy comes from size and
  weight, not colour or capitals.
- **Sentence case everywhere**: titles, buttons, menu items, labels. No all-caps labels and
  no letter-spaced small text.
- **Numbers that change** (stats, times, sizes, percentages) use
  `font-variant-numeric: tabular-nums` so they don't jitter.
- **Monospace** (`--font-mono`) only for what people would type or copy: commands, paths,
  keys, code. Not for labels or numbers.
- Keep reading lines under about 80 characters: settings descriptions and dialog text get a
  `max-width`.

## Shape, depth, spacing

- **Corners have a hierarchy** (CONVENTIONS.md): windows and panels `--radius`, every
  control `--radius-control`, small things `--radius-sm`, only switches, badges and
  swatches round. Corners show what a thing is, so don't round a card like a button.
- **Depth means floating.** `--shadow-lg` for windows and anything that floats over them
  (menus, popovers, dialogs, the launcher). `--shadow-sm` for small lifted things. Things
  that sit in their container get no shadow. Separate them with a surface change or
  spacing first, and a `--border` line only when that isn't enough.
- **Blur is optional.** People can turn it off (`:root.no-blur`), so a surface must read
  well solid. Don't design anything that depends on it. What sets a `backdrop-filter` or a
  see-through background of its own, not through `--blur` and `--surface`, needs its own
  `:root.no-blur` rule.
- **Spacing** is the `--space-*` scale. Related things sit closer than unrelated ones:
  `--space-2` inside a group, `--space-4` to `--space-5` between groups.
- **Touch targets** are at least `--control-h`. On the mobile shell, at least 44 px.

## Motion

Short and plain: `--ease` transitions only, and only in answer to something the person
did (open, close, select, press). Nothing animates on its own. `:root.no-anim` and reduced
motion set `--ease` to 0, so never put a state change in an animation that only shows if
it plays. (The wallpaper is the exception: an animated one moves while nobody works, as the
screensaver.) Spring physics, glass, shaders on the shell's own surfaces, the island bar and the
zoomable canvas are pinned in `future_work.md`: don't add them.

## Build from reusable components

Every part of the shell is built from the kit's components, so
that apps and new modules are easy to write. [COMPONENTS.md](COMPONENTS.md) lists the
components, their states and props. In practice:

- A screen is a composition of kit components. If a design needs something the kit
  doesn't have, the new component (or a new option on an existing one) goes into the kit
  and the gallery first, written generally, and then the screen uses it. No one-off
  controls inside a screen's own files.
- Components take data and callbacks. They don't call the server or the session
  themselves unless there's no other way, so a module or another shell can reuse them.
- Previews (of a theme, a bar's position, window buttons) are drawn with the real
  components at a small size, not hand-drawn look-alikes, so they can't drift from what
  they show.

## Patterns

### Windows

The title bar shows the app's title and takes the accent tint only when
focused. Its buttons have two settings of their own: their style (icons, or coloured
circles) and their placement (left or right end); the app's icon takes the other end.
Any style works at either end. Unfocused windows lose colour from their controls, not from their content.

### The bar

From the start: the Apps button (accent), the running apps, then on the far
side the tray, status and clock. The focused app has `--accent-weak` behind it and a mark
toward the screen edge; other open apps have a small mark. The bar can sit on any edge, so
designs have to work vertically too.

### Menus and popovers

Open from what they belong to, through the kit's overlays.
Destructive items go last, after a separator, in `--critical`. Ending something asks first
with `confirmDialog`, which says what will happen ("Its apps will be closed, in every
tab.").

### Settings

A list of sections on the left, one section on the right, with groups
(`Section`) of rows (`SettingRow`). Each row has a label, an optional one-line
description, and the control on the right. Only headings are bold. Under the section's title, one
line says what it covers or where its settings apply; a setting that's an exception has a badge.
The open section lists its groups in the sidebar, as links. Rarely changed settings are folded away
at the end of the group they belong to (`Fold`), not in a separate block or screen. A setting that
can't matter now (the speed of a still wallpaper) isn't shown. A number's unit is beside its field,
not in its label. Things people have several of (devices, assistants) are plain rows, with what's
rarely needed behind Edit. Choices people judge by eye (theme, wallpaper, quality presets) show a
preview, like the kit's `OptionCards`, not a dropdown.

### Data screens

For the system monitor and similar. Summary meters first: name, current
value large, a short history graph, a detail line. Then the full list as a table with
sortable headers (`SortHeader`), numbers right-aligned, the busiest values tinted. Actions
on the selection sit above the table, and the destructive one is the only filled button.

### Dialogs

A title that's the question or the task, one or two sentences, and buttons
named for what they do ("End session", "Log out"), primary last. Never "OK"/"Cancel" for
a destructive action.

### Empty and failed states

Say what's missing or what went wrong and what to do next
("No sessions running. Start one to open apps here."), with the button to do it. No
apologies, no vague "Something went wrong".

### Mobile shell

Full-screen apps, a home screen, an app switcher. Same tokens and kit,
bigger targets, one column.

## Words

CONVENTIONS.md has the rule (plain, short, what happens and not how it's built). In
practice:

- Name things the way people see them: a **session** is a desktop that keeps running; a
  **window**, an **app**, a **device** (a browser that's logged in).
- People know **WebDE** and **the desktop**. "The shell" is our word, not theirs. The computer
  WebDE runs on is **the server**, never "the host".
- **Log in** and **log out**, never "sign in". **Log out** closes a browser's access.
  **End session** closes its apps. They aren't the same, so never mix them.
- **Full screen**, or **full-screen** before a noun, never "fullscreen". **Statistics**, not
  "figures" or "numbers". British spelling: colour, centre, licence.

**Labels** name the thing ("Frame rate limit") or say what turning it on does ("Dim the screen
when idle"). Sentence case, no full stop, badges too. No questions, no "I" or "my".

**Descriptions** are whole sentences with a full stop: one, or two short ones. Say what the setting
does, then what's worth knowing before changing it. No notes to oneself ("Off: never", "0: no
limit"): write "Set to 0 for no limit." No "it" or "they" without the thing it stands for. Leave a
description out if it only repeats the label.

**Buttons** are verbs that say what happens: "Start session", "Save", "End process". The toast or
status afterwards uses the same verb ("Session started").

**Errors** are "Couldn't", what was being done, a colon and the reason: "Couldn't rename the
device: this device is no longer logged in." Then what to do, if there's something. A program or a
device that's silent "isn't responding".

**Places** are named in words: "under Sound in Settings", no arrows. (The docs do use
"Settings → Sound".)

**Marks:** curly quotes and apostrophes. No middle dots between facts: use a sentence, a comma or
two lines. "Loading…" while waiting.

**Units:** numbers carry them and are rounded to what matters ("3 h 12 min", "1.9 GB", "14 ms").
What goes over the network is in bits a second (kbit/s, Mbit/s), what's stored in bytes.

## Things that make a screen look generic

Avoid them unless there's a reason:

- Every block in an identical card with the same shadow.
- Gradient washes as decoration.
- A small all-caps label above every heading.
- Monospace for labels and numbers.
- `→` or emoji in buttons and labels.
- Numbered markers (1, 2, 3) on things that aren't steps.
- More than one accent-filled thing per view.

## Checking a design

Before calling a UI change done, in a browser against your own WebDE:

1. Dark and light.
2. The default accent, a very light one, a very dark one.
3. Text size at its smallest and largest, and corner radius at 0 and at its largest.
4. Keyboard only: every control reachable, focus ring visible (`--focus-ring`), Escape
   closes the innermost thing.
5. A narrow window and the mobile shell, if the screen appears there.
6. Animations off and blur off.
7. Long names (a 60-character window title, a long host name) and empty lists.

Then add the screen or the new control to the gallery if it isn't there.

## Direction (decided 2026-12-10)

From the second round of mockups, on the design canvas
(https://claude.ai/artifact/SFRxSrEXvYi7kFD7CSnPFG, page "Round 2: polish the current
shell"; the reusable components are on its "Components" page). Check both pages, and use
the frontend-design skill, before writing UI.

**The mockups are a reference, not a spec.** They show the direction: the look, how a
screen is laid out, and how settings become more visual. Their wording, options, numbers
and exact layout are illustrative. Some options shown don't exist, some are simplified or
merged, and some are only ideas. So:

- Don't copy a mockup's settings or options into the code. The settings model
  (`components/settings/`) and the behaviour behind it decide what exists. A mockup only
  suggests how to present it.
- Where a mockup and the code disagree, the code's behaviour wins unless the user decides
  otherwise. Ask when unsure, and don't add an option just because a mockup shows one.
- Take the decisions from this section, not from details in a picture.

What was decided:

- **Keep the shell's current look and feel**: its palette, its corners, its density, its
  plainer, less "modern" style. The work is polish and consistency, not a restyle.
- **Keep how the launcher works**: search on top, categories down the left, Frequent then
  the app list on the right, a footer with System monitor, Sessions, Settings and Log out.
  Polish it (an app's description, not its command line, under its name), don't rethink it.
- **Window buttons**: two separate settings, "Window button style" (icons, or coloured
  circles) and "Window button placement" (left or right). Icons are the default style
  (left, chosen before there was a style, keeps the circles it had), and round GNOME-style
  buttons aren't offered.
- **Separate settings stay separate.** One setting is never shown as a choice of
  another, even when they look related (Streaming's Quality, how much the picture is
  compressed, and Motion, when moving things are sent as video, are two settings).
- **The file dialog's path is a plain text field**: you can type or paste a path, and as you
  type it lists the folders inside the folder typed so far that match what follows
  (Tab completes, Enter opens). Breadcrumbs alone aren't enough.
- **Settings should be more visual**: choices people judge by eye are pictures (theme,
  wallpaper, window buttons, icon size, which edge a bar is on), and every section uses
  the same two row kinds: a row with its control on the right, and a wide row with a
  picker under its label. Where a whole section is kept by this browser, say so once by
  its title, not as a badge on every row.

The first round (a bolder restyle: rounder controls, a new font, a geometric wallpaper,
the greeter and a project site) is on the canvas's "Round 1" page. Its restyle was not
taken up.
