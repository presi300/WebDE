# The shell's components: what to build

The plan for the default shell's component kit (`web/packages/shell/src/kit/`): what's
there, what each part should become, and what's still missing, so that every screen in the
mockups can be put together from kit parts and nothing else. Read it with
[DESIGN.md](DESIGN.md) (how things should look and behave) and the kit rules in
[CONVENTIONS.md](CONVENTIONS.md).

The components are drawn, with their states, on the design canvas's "Components" page
(https://claude.ai/artifact/SFRxSrEXvYi7kFD7CSnPFG). Like the mockups, those drawings and
the props below are a **starting point, not a spec**. Change a name or a prop when the
code shows a better one, but keep each component's job and its rules.

## Rules for every component

- **General, not tied to one screen.** A component takes data and callbacks. It doesn't
  read the session, the server or the shell's config itself, so a module, an app or
  another shell can use it. Wrappers that bind a component to a setting
  (`settings/controls.tsx`) stay outside the kit.
- **Tokens only.** Sizes, colours, corners and motion come from `tokens.css`. Every state
  has its look: hover, pressed, focus (`--focus-ring`), selected, disabled, and invalid
  where it applies. It works in dark and light, with any accent, at every text size and
  corner radius.
- **Keyboard and screen readers.** Every control works from the keyboard, with the usual
  pattern for its role (listed for each component below). Real elements (`button`,
  `input`, `table`) and ARIA roles, `aria-label` on anything without visible text.
- **Controlled.** Values come in as `value` and go out through `onChange`. Components keep
  only passing state (open or closed, hover, a drag in progress).
- **In the gallery.** A new component, or a new prop, goes into `#gallery` with all its
  states in the same change.
- **Small.** No new dependency without asking. Big, seldom-used parts load on demand. The
  main script stays under 1 MiB: a component only a lazily loaded screen uses gets a file
  of its own (`table.tsx`, `meter.tsx`, `choosers.tsx`, `combobox.tsx`, `reorder.tsx`), so the main script doesn't carry it.

## At a glance

Status: **keep** (fine as it is), **extend** (change it as described), **new** (add it),
**promote** (exists outside the kit; move it in and make it general).

| Component | Status | Used by |
|---|---|---|
| Icon, Button, IconButton | keep | everywhere |
| Badge | extend | settings rows, sessions, devices |
| Chip | keep | widget options, filters |
| Kbd | new | launcher, menus, hints |
| StatusDot | new | bar, sessions, status menu, devices |
| TextField, TextArea, SearchField | keep | everywhere |
| CodeField | built | shaders of one's own |
| Prose | built | the assistant's answers |
| Select | keep | settings |
| Toggle | keep | settings, menus |
| Slider | keep | settings, sound |
| Tabs | extend | monitor, edge choice, small choices |
| OptionCards | built | theme, wallpaper, window buttons, quality; motion, icon size |
| Swatches | built | accent colour, screenshot marks |
| AreaSelect | built | screenshots: the area to capture, cropping |
| Combobox | built | file dialog path, anything with suggestions |
| PathField | built | file dialog |
| ReorderList | built | bar widgets, pinned apps |
| Panel, Section | keep | everywhere |
| SettingRow | extend | settings |
| NavList | built | settings, monitor, file dialog places |
| SidebarLayout, Toolbar | built | settings, monitor, file dialog, shortcuts |
| List, ListItem | extend | menus, launcher, devices, running apps |
| ListGroup | built | shortcuts; launcher, processes, running apps |
| SliderRow | built | sound menu, sound settings, quick settings |
| Stats | new | status menu, streaming "Right now", performance |
| Notice | built | what slows the session down: status menu, quick settings, streaming |
| Progress | built | installing the chat's programs |
| EmptyState | new | lists with nothing in them |
| DataTable | built | processes, sessions; file dialog, devices |
| Graph, SortHeader | keep (SortHeader goes into DataTable) | monitor, status |
| Meter | built | monitor resources; status menu |
| Calendar | built | clock |
| Popover, ContextMenu, Tooltip | keep | everywhere |
| Menu | extend | right-click menus, bar menus |
| Dialog | keep | questions, renaming, passwords |
| Toast | extend | confirmations, connection notices |
| DropTarget | built | downloading files dragged in an app |
| NotificationCard | built | app notifications |
| ActionBar | built | the Save bar, selection actions |
| MessageCard | built (was `NoticeCard`) | log in, unlock, session states |
| TitleBar | built | windows, previews |
| Tile | built | launcher, mobile home screen, desktop icons |
| WindowCard | built | window previews, the window switcher, mobile app switcher |
| ToggleTile | built | quick settings (desktop and phone) |
| Miniature | built | previews in settings |

## Small pieces

### Badge

*Extend.* Add `icon?: LucideIcon`. Tones stay neutral, accent, ok, warning,
critical. For short facts ("this browser", "3 windows"), never for actions.

### Kbd

*New.* `<Kbd keys="Super" />`, `<Kbd keys={['Ctrl', 'F']} />`: keys as people
see them. On a Mac it shows ⌘ for the Command key (use `isMac`). Used in menus (the
`shortcut` of a MenuItem renders one), the launcher's search and hints.

### StatusDot

*New.* `{ tone: 'ok' | 'warning' | 'critical' | 'idle' | 'accent'; label:
string; showLabel?: boolean }`. A dot plus words. When `showLabel` is false the label is
still the tooltip and what screen readers say, because state is never colour alone.

## Fields and choices

### Tabs

*Extend.* Add `size?: 'sm' | 'md'` and `full?: boolean` (stretch to the width).
It's the segmented control: one choice among two to five short options, shown at once.
Keys: arrows move and choose, Home and End.

### OptionCards

*Built, in `kit/fields.tsx`.* The visual chooser.

```ts
options: readonly {
  value: T; label: string; description?: string; icon?: LucideIcon;
  /** A picture of the choice: drawn with real components through Miniature,
   * a wallpaper's image, a sample of text. */
  preview?: ReactNode;
  disabled?: boolean;
  /** It can be changed (onEdit). */
  editable?: boolean;
  /** It can't be taken away (onRemove). */
  fixed?: boolean;
}[];
columns?: number;
/** Without columns: as many as fit, this wide or more. */
minWidth?: number;
/** 'card' (default): the picture (or icon) over the words. 'compact': icon and words in a row. */
look?: 'card' | 'compact';
/** Each can be taken away, but for the last and fixed ones: a button on the card (pointed at), or Delete. */
onRemove?: (v: T) => void;
/** For the options that are editable: a pencil on the card, or F2. */
onEdit?: (v: T) => void;
```

The selected card gets the accent ring and a check. Keys stay as they are (radiogroup,
arrows), and skip disabled cards. One OptionCards is one setting. Two settings are never
shown as choices of one (see DESIGN.md). In Settings, `shellCards` (`settings/controls.tsx`)
makes one for a shell setting, with pictures made from the settings as they are.

### TextArea for messages

*Built, in `kit/fields.tsx`.* With `onEnter`, a TextArea is for writing to someone: Enter sends,
Shift+Enter starts a new line, and it's in the page's font and grows with what's in it. `onChange` hears
every key; `onCommit`, as elsewhere, when it's left. `prose` gives one that doesn't send the same look.

### Prose

*Built, in `kit/prose.tsx`.* Text somebody else wrote, in Markdown: `{ text: string }`. Paragraphs,
headings, lists, quotes, tables and code. Everything becomes React elements, never HTML, links open in a
new tab and only to websites, and pictures aren't loaded.

### CodeField

*Built, in `kit/code.tsx`.* Code, with line numbers and colours. A plain textarea under it all, so
typing, undo and screen readers work as in any other.

```ts
{ value: string; onChange: (code: string) => void; label: string;
  /** The code in pieces ({text, kind}); joined, they have to be the code again. */
  colours: (code: string) => CodeToken[];
  errorLine?: number; invalid?: boolean; describedBy?: string; autoFocus?: boolean;
  /** focus(), showLine(n): select it and scroll to it. */
  ref?: Ref<CodeFieldHandle> }
```

The colours are tokens (`--code-keyword` and so on), for dark and light. The language's own
pieces come from outside (`saver/glsl.ts`).

### Swatches

*Built.* Colours to pick from, plus your own.

```ts
{ value: string; colors: readonly { color: string; name: string }[];
  onChange: (c: string) => void; label: string; custom?: boolean }
```

Round swatches with a ring when chosen. `custom` adds an "Other…" button that opens the
browser's colour picker; a colour that isn't one of them shows on it. A radiogroup: arrows
move, and the name is each swatch's label.

### AreaSelect

*Built, in `kit/area.tsx`.* A rectangle over a picture or the screen.

```ts
{ value: Area | null; onChange: (a: Area | null) => void; label: string;
  describe?: (a: Area) => string; onDrag?: (dragging: boolean) => void }
```

It fills its parent and works in its CSS pixels. Drag to draw one, drag it to move it, its
eight handles to resize it; the rest is dimmed (`--dim`). `describe` is the text at its
corner (its size), `onDrag` lets what floats over it get out of the way. Arrows move it,
Shift and the arrows resize it, Ctrl makes the steps single pixels.

### Combobox

*Built, in `kit/combobox.tsx`.* A text field with suggestions under it.

```ts
{ value: string; onChange: (v: string) => void;
  suggestions: readonly { value: string; label: ReactNode; detail?: string; icon?: LucideIcon }[];
  onPick: (s) => void; onEnter?: () => void; loading?: boolean;
  /** A line above the suggestions ("Folders in ~/Downloads starting with “we”"). */
  heading?: string; footer?: ReactNode; label: string; icon?: LucideIcon;
  /** Highlight the first one, so Enter takes it. */ highlightFirst?: boolean;
  /** Keys first, with the one highlighted ("/" in PathField). */
  onKeyDown?: (e, active) => void; onEscape?: () => void }
```

The list opens as the value changes while the field has the keyboard (typed, or set by
the caller, as the file dialog does for `/` and `~` typed in its list), and closes on
Escape, Enter or leaving the field. It hangs under the field, inside what holds it. ↑ and ↓ move
(`aria-activedescendant`, so focus stays in the field), Enter takes the highlighted one,
and Tab completes the common part. The list is a passive overlay that doesn't take the
keyboard. The caller works out the suggestions, so the kit never reads files.

### PathField

*Built, on Combobox.* Typing or pasting a path. As you type, it lists the
folders inside the folder typed so far that start with the rest, with what matched in bold.

```ts
{ value: string; onChange: (v: string) => void; onOpen: (path: string) => void;
  list: (folder: string) => Promise<{ name: string; detail?: string }[]>; home?: string;
  label?: string; onEscape?: () => void }
```

It asks `list` for each folder once. Hidden folders show once what's typed starts with a
dot. Enter opens the one highlighted (the first, while there's a name being typed), or
else the path typed; the caller resolves relative paths. In the file dialog it replaced the
breadcrumbs: it always shows the folder shown (from `~` in the home folder), Escape puts
that back, and after a folder opens the list of files has the keyboard.

`/` after a suggestion goes into it, and `~` stands for `home`. Monospace text, because
it's something you type. It sits in the file dialog's toolbar next to an "up a folder"
button.

### ReorderList

*Built, in `kit/reorder.tsx`.* Items you put in order: drag them, or use the keyboard.

```ts
{ items: readonly { id: string; label: string; icon?: LucideIcon; media?: ReactNode;
    detail?: ReactNode; end?: ReactNode; grow?: boolean }[];
  onReorder: (ids: string[]) => void; selected?: string; onSelect?: (id: string) => void;
  direction?: 'row' | 'column'; label: string;
  /** Lists items can move between (a bar's widgets to another bar). */
  group?: string; name?: string; onMoveOut?: (id: string, toList: string, index: number) => void;
  onRemove?: (id: string) => void }
```

Keys: arrows select, Alt with an arrow moves the selected item, and Delete calls
`onRemove` if it's given. While dragging, the item lifts (`--shadow-sm`) and a gap shows
where it will land. Use pointer events, not the HTML drag API: it has to work with touch
and inside WebDE's key capture. Its position after a move is announced
(`aria-live`: "Clock moved to 5 of 7").

An item drags by its grip, or anywhere but its controls (`end`: options, a remove button).
The items between step aside while it moves. Dropped on another list of the same `group`,
that list lights up and the item's list gets `onMoveOut` with the other's `name`. Desktop
icons aren't on it: they have places on the desktop, not an order.

## Rows, lists and layout

### SettingRow

*Extend.* Two looks only: inline (control on the right) and `stacked`
(control under the words, for pickers and lists). Add `aside?: ReactNode` (a link or a
legend on the right of the label), `note?: ReactNode` (something about it on this machine, now)
and `disabledReason?: string`. The reason shows under
the description, so it's never just greyed out without saying why.

### Section

*Keep.* The group title above a framed set of rows. A whole section kept in
one place says so once, in `description` or by the page title, not as a badge on every
row.

### NavList

*Built, in `kit/layout.tsx`.* The list of sections down the left of Settings,
the monitor and the file dialog.

```ts
{ items: readonly { id: string; label: string; icon: LucideIcon; badge?: ReactNode; title?: string }[];
  value: string; onChange: (id: string) => void; label: string;
  header?: ReactNode; footer?: ReactNode }
```

`header` holds a SearchField, `footer` something like the host name. Arrows move, and
Enter or Space opens. The open item has `aria-current="page"`; a `value` that matches no
item (Settings while searching) marks none.

### SidebarLayout

*Built.* `{ sidebar: ReactNode; toolbar?: ReactNode; children; footer?:
ReactNode; bodyClassName?; bodyRef?; divided?: boolean }`: a NavList beside the content,
with an optional toolbar on top and footer below; the content scrolls between them. It's
a size container: under 600 px wide (the window's width, not the screen's) the NavList
becomes a strip across the top that scrolls sideways, its header above it and its footer
hidden. `--k-nav-width` sets the sidebar's width. **Toolbar** (built): `{ start?:
ReactNode; end?: ReactNode; label? }`, a row that wraps on narrow windows.

### ListItem

*Extend.* Add `description?: string` (a second line that isn't the subtitle
style), `badge?: ReactNode` and `disabled`. Its `media` takes an AppIcon or any picture.

### ListGroup

*New.* A heading over a run of rows that can fold.

```ts
{ title: string; count?: number; open?: boolean; onToggle?: (open: boolean) => void;
  media?: ReactNode; level?: 2 | 3 | 4 | 5; children }
```

With `onToggle`, the heading is a button with a chevron and `aria-expanded`; without it,
the heading doesn't fold (the shortcuts page's groups by app, with the app's icon as
`media`). It's used for "Frequent" in
the launcher, "With windows" and "Running in the background", and inside DataTable for
"Apps" and "Background processes".

### SliderRow

*Built.* A volume or level.

```ts
{ media?: ReactNode; label: string; detail?: ReactNode; value: number; onChange: (v: number) => void;
  min?; max?; step?; muted?: boolean; onMute?: (m: boolean) => void; muteIcon?; mutedIcon?;
  format?: (v: number) => string; warnAbove?: number; wheelStep?: number }
```

The name and value on one line with the slider under it, and an optional mute button
(IconButton, "Mute Firefox" and "Unmute Firefox"). Scrolling over the slider changes the
value by `wheelStep`, as the bar's sound button does, and doesn't scroll the page.
`warnAbove` marks values past it (sound louder than 100 %). The mixer (bar, Settings,
mobile) and the quick settings' volume use it.

### Notice

*Built.* A state worth knowing, in place among what it's about: its icon, a
title, and a line on what to do. It comes and goes with the state; something that
*happened* is a Toast.

```ts
{ tone?: 'ok' | 'warning' | 'critical'; title: string; children?: ReactNode }
```

### Progress

*Built, in `kit/progress.tsx`.* How far something is that takes a while, in
place: words, a thin bar, and room at the end for a button that cancels. With
`value` null it only shows that it goes on.

```ts
{ label: string; value: number | null; detail?: string; children?: ReactNode }
```

### Stats

*New.* Facts as name and value pairs, aligned, with tabular numbers.

```ts
{ items: readonly { label: string; value: ReactNode; title?: string }[]; columns?: 1 | 2 | 3; look?: 'well' | 'plain' }
```

`well` sits on `--surface-sunken`, as in the status menu. `plain` is a grid of label over
value, as on the Performance tab. It renders as a `<dl>`.

### EmptyState

*New.* `{ icon?: LucideIcon; title: string; children?; action?: ReactNode
}`: what's missing and what to do next ("No sessions running", then "Start one"). Used in
place of a list that's empty.

## Data

### DataTable

*Built, in `kit/table.tsx`.*

```ts
interface Column<R> {
  id: string; label: string; align?: 'start' | 'end'; width?: string;
  /** A total or summary over the label (the monitor's "41%" over CPU). */
  summary?: string;
  value: (r: R) => ReactNode; sortable?: boolean;
  /** 0–1: tints the cell (busy values), as the monitor does. */
  heat?: (r: R) => number;
  cellClass?: (r: R) => string | undefined;
}
{ columns: Column<R>[]; rows?: readonly R[]; rowKey: (r: R) => string;
  groups?: readonly { key: string; title: string; rows: readonly R[]; count?: number;
    open?: boolean; onToggle?: (open: boolean) => void }[];
  sort?: { column: string; dir: 'asc' | 'desc' }; onSort?: (column: string) => void;
  selected?: string | null; onSelect?: (key: string) => void; onOpen?: (key: string) => void;
  onContextMenu?: (key: string, at: MenuPoint) => void; onKeyDown?;
  rowTitle?; rowClass?; empty?: ReactNode; label: string; layout?: 'fixed' | 'auto' }
```

A real `<table>`, a `<tbody>` to each group. Headers of sortable columns are SortHeaders;
the caller sorts (so it can keep an app's processes under the app). Group headings run
across the table, like ListGroup's, and fold with `onToggle`. ↑ and ↓ move the selection
(Home, End), Enter calls `onOpen`, and the menu key or Shift+F10 calls `onContextMenu`
under the row; other keys go to `onKeyDown` first. The header stays put while the rows
scroll. It renders every row (fine for the few hundred processes a machine has); rendering
only the rows in view is for when a table needs it.

### Meter

*Built, in `kit/meter.tsx`.* One resource: its name, its value, a detail line and
its recent history.

```ts
{ label: string; value: string; detail?: string; series: Series[]; length: number; max?: number;
  selected?: boolean; onSelect?: () => void; size?: 'sm' | 'md' }
```

It draws a Graph: beside the words ('sm', the Performance tab's list) or under them
('md'). When it has `onSelect` it's an option in a listbox; the list moves between them.

### Calendar

*Built, in `kit/data.tsx`.* `{ month: Date; onMonth: (d: Date) => void; today:
Date; selected?: Date; onPick?: (d: Date) => void; weekStart?: number }`. A month grid with
today marked, previous and next buttons, and "Back to this month" away from it. A grid:
arrows move by a day or a week, PageUp and PageDown by a month, Home and End to the week's
ends, Enter picks. Day and month names come from the browser's language; weeks start on
Monday (as the clock always did) unless `weekStart` says otherwise.

## Overlays and feedback

### Menu

*Extend.* MenuItem gains `description?: string` (a second line, for the status
menu's actions) and `heading?: string` (a group title in a menu). Destructive items go
last, after a separator. `shortcut` renders as a Kbd.

### Toast

*Extend.* Add `tone?: 'neutral' | 'ok' | 'warning' | 'critical'`, `icon?` and
`action?: { label: string; onClick: () => void }`. Short confirmations ("Session renamed")
close by themselves. Ones with an action or a problem stay until they're dealt with. The
connection notice ("Connection lost. Reconnecting…", with "Reconnect now") is a Toast at
the bottom centre.

### DropTarget

*Built, in `kit/layout.tsx`.* A place to drop what's being dragged, shown while there is something for
it: `{ icon: LucideIcon; title: string; detail?: string; onDrop: () => void }`. The title says what
dropping does, `detail` what's dragged. It works by pointer events: for drags the browser doesn't know
of (an app's).

### NotificationCard

*Built, in `kit/shell.tsx`.* An app's notification.

```ts
{ app: string; icon?: ReactNode; title: string; body?: string; time: string;
  actions?: readonly { id: string; label: string }[]; onAction: (id: string) => void; onClose: () => void;
  /** A click on the card: the app's default action. */ onOpen?: () => void; urgent?: boolean }
```

The first action is the secondary button, the rest are plain. It stacks in the corner
(`.notifications`). `urgent` marks it with the critical colour along its edge; the close
button shows on hover or focus (always on touch screens).

### ActionBar

*Built, in `kit/shell.tsx`.* A bar along the bottom of a view while
something is pending: `{ message: ReactNode; actions: ReactNode; tone?: 'accent' |
'warning'; label?: string }`, with a line of its tone along its top. It's the Save bar
for system settings ("1 system setting changed. It applies after Save." with Undo and
Save), and actions on a selection. It's a `status` region, and it never covers the last row
(the view adds room under its content).

### MessageCard

*Built, in `kit/shell.tsx`; it was `NoticeCard`.* A card in the middle
of the screen, over a dimmed backdrop: `{ icon: LucideIcon; tone?: 'neutral' | 'accent' |
'critical'; title: string; children?; actions?; soft?: boolean }`: an icon, a title, words,
then actions. `soft` dims less (nothing went wrong). `MessageIcon` is its round icon alone,
for cards laid out otherwise (the authentication dialog). It's used for log in, unlock, no
session shown, a session in another tab, and a session that stopped.

## Shell pieces

### TitleBar

*Built, in `kit/shell.tsx`, taken out of `Windows.tsx`.* `{ title: string;
icon?: ReactNode; focused: boolean; buttons: { style: 'icons' | 'circles'; placement:
'left' | 'right' }; maximized?: boolean; canMinimize?: boolean; align?: 'start' | 'center'; onMinimize,
onMaximize, onClose }`, and the bar's own events (dragging, double clicks, its menu). The
real windows use it, and so do the pictures of window buttons and themes in Settings,
through Miniature. The two button settings apply independently, and the app's icon takes
the other end. Pressing a button doesn't take the keyboard from the app. `canMinimize={false}`
leaves that button out (dialogs in their window's own tab).

### Tile

*Built, in `kit/shell.tsx`.* An app or a place as an icon over its name.

```ts
{ media: ReactNode; label: string; size?: 'sm' | 'md' | 'lg'; running?: number;
  selected?: boolean; onOpen: () => void; onContextMenu?: (e) => void;
  /** 'double' for desktop icons (Enter opens it too). */ openOn?: 'click' | 'double';
  /** Over the icon's corner: open in another session. */ badge?: ReactNode }
```

Its width is by size (72, 84 and 92 px); `--k-tile-w: auto` lets a grid's cells set it (the
launcher, the phone's home screen).

`running` draws the marks the bar uses (a dot per window). It's used for launcher
Frequent, the mobile home screen and desktop icons. The name wraps to two lines, then
ends in "…".

### WindowCard

*Built, in `kit/shell.tsx`.* A window's still with its icon, title and a
close button: `{ title: string; icon?: ReactNode; still: ReactNode; active?: boolean;
minimized?: boolean; ownTab?: boolean; option?: boolean; onOpen; onClose?; onContextMenu? }`. Minimized
windows are dimmed and marked "Minimized", those in a browser tab of their own (`ownTab`)
"In its own tab"; `option` makes it a listbox's option (the window
switcher). `--wcard-w` sets its width. It's used for task previews (hover), the window
switcher and the mobile app switcher, which wraps each card in what swipes it away (the
pointer is captured only once it's a swipe, so taps on the card and its close button stay
clicks).

### ToggleTile

*Built, in `kit/shell.tsx`.* A big on/off button with a state line: `{
icon; label; state?: string; on?: boolean; onChange; disabled? }`. It's used in the mobile
quick settings. `aria-pressed`, and the state line always in words ("On", "Off", "Not
available"). Without `on` it's an action (Settings, Log out): no `aria-pressed`, no state.

### Miniature

*Built, in `kit/layout.tsx`.* Draws real components small, for previews.

```ts
{ width: number; height: number; scale?: number; fit?: boolean; children: ReactNode; label: string }
```

It renders its children at full size, scales them down with `transform` (by `scale`, or
with `fit` to the width it's given), and makes them `inert` so nothing inside can be
clicked or focused. To the screen reader it's an image with `label`. The theme cards and
the window-button pictures are built from it, so a preview can't drift from the real
thing; `.k-dark` and `.k-light` (tokens.css) give a preview a palette of its own. The
screen with its bars (Desktop & bars) is next.

## Building them

Order, so each step builds on what's there (all six steps are done):

1. Small pieces and extensions: Badge, Kbd, StatusDot, Tabs, ListItem, Menu, Toast,
   SettingRow, Stats, EmptyState.
2. Layout: NavList, SidebarLayout, Toolbar, ListGroup. Then move Settings, the monitor and
   the file dialog onto them.
3. Choosers: Miniature, TitleBar, then OptionCards with previews, Swatches, SliderRow.
   Then Appearance, Sound and Streaming.
4. Data: DataTable (with ListGroup), Meter, Calendar. Then the monitor and the clock.
5. Input: Combobox, PathField, ReorderList. Then the file dialog and Desktop & bars.
6. Shell pieces: Tile, WindowCard, ToggleTile, NotificationCard, ActionBar, MessageCard.
   Then the launcher, task previews, the mobile shell, notifications and the session
   screens.

Each step updates the gallery, keeps the screens that already use a component working,
and passes `tests/all.sh`. Screens move onto a component in the same change that adds it,
or in the very next one, so nothing is left half on the old code.
