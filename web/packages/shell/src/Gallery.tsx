// Every kit component in every state, in light and dark, with any accent:
// for checking the look (and for shell developers to see what there is).
// Opened at #gallery; loaded only then, so it costs the shell nothing.

import { useLayoutEffect, useState } from 'react';
import { AppWindow, Bell, Check, CircleStop, Clock, Copy, Download, Mic, FolderOpen, Layers, LayoutGrid, Monitor, Moon, MoveHorizontal, Pencil, Plus, SearchX, Settings, Sun, Terminal, Trash2, Volume2, Wifi, X } from 'lucide-react';
import { ACCENTS, DEFAULT_CONFIG } from './shell/config';
import { BUILT_IN, wallpaperCss, without } from './shell/wallpapers';
import { colours } from './components/saver/glsl';
import './gallery.css';
import {
  accentColors, ActionBar, applyTheme, AreaSelect, Badge, Button, Calendar, Chip, cls, Coachmark, CodeField, Combobox, ContextMenu, contrast, DataTable, Dialog, DropTarget, EmptyState, Fold, Graph, Icon, IconButton, Kbd, List, ListGroup, ListItem, Menu, MessageCard, Meter, Miniature, NotificationCard, NavList, Notice, OptionCards, Panel, parseHex, PathField, Progress, ReorderList,
  Popover, Prose, SearchField, Section, Select, SettingRow, SidebarLayout, Slider, SliderRow, Stats, StatusDot, Swatches, Tabs, TextArea, TextField, Tile, Toast, Toggle, ToggleTile, Toolbar, Tooltip, TitleBar, usePopover, WindowCard, type Area, type MenuItem,
} from '@webde/kit';
import { KeyField } from './components/KeyField';

const DEFAULT_THEME = DEFAULT_CONFIG.theme;

const WAVE = Array.from({ length: 40 }, (_, i) => 50 + 35 * Math.sin(i / 4));
const WAVE2 = Array.from({ length: 40 }, (_, i) => 30 + 20 * Math.cos(i / 3));
const ROWS = [{ n: 'Terminal', c: 2.4 }, { n: 'Files', c: 0.3 }, { n: 'Web browser', c: 18.2 }];

const MENU: MenuItem[] = [
  { heading: 'Window' },
  { label: 'Open', icon: FolderOpen, shortcut: 'Enter', action: () => {} },
  { label: 'Copy', icon: Copy, shortcut: 'Ctrl+C', action: () => {} },
  { label: 'Keep above others', icon: Layers, description: 'Stays on top of other windows', action: () => {} },
  { label: 'Show hidden files', checked: true, action: () => {} },
  { label: 'More', icon: Settings, submenu: [{ label: 'Rename…', icon: Pencil, action: () => {} }, { label: 'Disabled', disabled: true }] },
  { separator: true },
  { label: 'Delete', icon: Trash2, danger: true, action: () => {} },
];

const TODAY = new Date();
const CODE = '// A sky.\nvoid mainImage(out vec4 c, in vec2 p) {\n  float y = p.y / iResolution.y;\n  c = vec4(mix(vec3(0.9, 0.5, 0.4), vec3(0.1, 0.1, 0.3), y), 1.0);\n}';

/** Folders for the gallery's path field. */
const TREE: Record<string, string[]> = {
  '/home/you/': ['Desktop', 'Documents', 'Downloads', 'Music', 'Pictures', 'Projects', '.config'],
  '/home/you/Downloads/': ['Screenshots', 'webde-builds', 'webde-old', 'weekly-reports'],
  '/home/you/Projects/': ['WebDE', 'website', 'notes'],
  '/': ['bin', 'etc', 'home', 'nix', 'tmp', 'usr', 'var'],
  '/home/': ['you'],
};
const listTree = async (f: string) => (TREE[f.endsWith('/') ? f : f + '/'] || []).map((name) => ({ name, detail: TREE[`${f}${name}/`] ? `${TREE[`${f}${name}/`].length} folders` : undefined }));
const COMMANDS = ['firefox', 'foot', 'gnome-calculator', 'gnome-text-editor', 'nautilus', 'pavucontrol'];
const WIDGET_ICONS = { menu: LayoutGrid, tasks: AppWindow, spacer: MoveHorizontal, clock: Clock, tray: Bell };

export function Gallery() {
  const [dark, setDark] = useState(true);
  const [accent, setAccent] = useState(ACCENTS[0].color);
  const [code, setCode] = useState(CODE);
  const [walls, setWalls] = useState([...BUILT_IN]);
  const [wall, setWall] = useState('aurora');
  const [radius, setRadius] = useState(DEFAULT_THEME.radius);
  const [chips, setChips] = useState({ seconds: true, date: false });
  const [text, setText] = useState('Hello');
  const [sortBy, setSortBy] = useState<'n' | 'c'>('c');
  const [search, setSearch] = useState('');
  const [on, setOn] = useState(true);
  const [vol, setVol] = useState(64);
  const [tab, setTab] = useState<'one' | 'two' | 'three'>('one');
  const [choice, setChoice] = useState<'auto' | 'lossless' | 'low'>('auto');
  const [dialog, setDialog] = useState(false);
  const [coach, setCoach] = useState<Element | null>(null);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const [anchor, toggle, close] = usePopover();
  const [area, setArea] = useState<Area | null>({ x: 60, y: 40, w: 160, h: 80 });
  const [picked, setPicked] = useState(1);
  const [keys, setKeys] = useState('Alt+Backquote');
  const [place, setPlace] = useState('apps');
  const [groups, setGroups] = useState({ windows: true, background: false, more: false });
  const [btnStyle, setBtnStyle] = useState<'icons' | 'circles'>('icons');
  const [placement, setPlacement] = useState<'left' | 'right'>('left');
  const [mode, setMode] = useState<'dark' | 'light'>('dark');
  const [meter, setMeter] = useState('cpu');
  const [tableOpen, setTableOpen] = useState(true);
  const [calMonth, setCalMonth] = useState(() => new Date(TODAY.getFullYear(), TODAY.getMonth(), 1));
  const [calDay, setCalDay] = useState<Date | undefined>(undefined);
  const [levels, setLevels] = useState({ firefox: 80, music: 130, muted: true });
  const [cmd, setCmd] = useState('gno');
  const [path, setPath] = useState('~/Downloads/we');
  const [opened, setOpened] = useState('');
  const [toggles, setToggles] = useState({ sound: true, mic: false });
  const [tileSel, setTileSel] = useState('Terminal');
  const [pinnedG, setPinnedG] = useState(['Terminal', 'Files', 'Web browser', 'Text editor']);
  const [bars, setBars] = useState<Record<string, (keyof typeof WIDGET_ICONS)[]>>({ top: ['menu', 'tasks', 'spacer', 'clock', 'tray'], bottom: [] });
  useLayoutEffect(() => applyTheme({ ...DEFAULT_THEME, mode: dark ? 'dark' : 'light', accent, radius }), [dark, accent, radius]);
  return (
    <div className="gallery">
      <header className="gallery-head">
        <h1>Components</h1>
        <Tabs label="Mode" value={dark ? 'dark' : 'light'} onChange={(v) => setDark(v === 'dark')}
          options={[{ value: 'dark', label: 'Dark', icon: Moon }, { value: 'light', label: 'Light', icon: Sun }]} />
        <Swatches label="Accent" value={accent} colors={ACCENTS} onChange={setAccent} custom />
        <Slider label="Corner radius" value={radius} min={0} max={16} onChange={setRadius} format={(v) => `${v} px`} />
      </header>

      <div className="gallery-grid">
        <Panel>
          <Section title="Buttons" description="Primary for the main action, secondary for the rest, plain in toolbars and lists.">
            <div className="gallery-row">
              <Button variant="primary">Save</Button>
              <Button>Cancel</Button>
              <Button variant="plain">Plain</Button>
              <Button variant="danger" icon={Trash2}>Delete</Button>
            </div>
            <div className="gallery-row">
              <Button variant="primary" icon={Plus} size="sm">New</Button>
              <Button size="sm">Small</Button>
              <Button variant="primary" disabled>Disabled</Button>
              <Button disabled>Disabled</Button>
              <Button variant="plain" active icon={Monitor}>Active</Button>
            </div>
            <div className="gallery-row">
              <IconButton icon={Settings} label="Settings" />
              <IconButton icon={Bell} label="Notifications" variant="secondary" />
              <IconButton icon={Volume2} label="Sound" size="sm" />
              <Tooltip text="A tooltip: hover a moment, or focus with the keyboard"><Button>Hover me</Button></Tooltip>
            </div>
            <div className="gallery-row">
              <Badge>3</Badge><Badge tone="accent">New</Badge><Badge tone="ok" icon={Check}>Saved</Badge><Badge tone="ok">Running</Badge><Badge tone="warning">Older version</Badge><Badge tone="critical">Not responding</Badge>
            </div>
            <div className="gallery-row">
              <StatusDot tone="ok" label="Connected" />
              <StatusDot tone="warning" label="Congested" />
              <StatusDot tone="critical" label="Not responding" />
              <StatusDot tone="idle" label="Stopped" />
              <StatusDot tone="accent" label="Hidden label" showLabel={false} />
            </div>
            <div className="gallery-row">
              <Kbd keys={['Ctrl', 'Shift', 'T']} /><Kbd keys={['Alt', 'Tab']} /><Kbd keys={['Cmd', 'Option', '←']} mac /><Kbd keys="Esc" />
            </div>
            <div className="gallery-row">
              <Chip on={chips.seconds} onChange={(v) => setChips({ ...chips, seconds: v })}>Seconds</Chip>
              <Chip on={chips.date} onChange={(v) => setChips({ ...chips, date: v })}>Date</Chip>
              <Chip on={false} onChange={() => {}} disabled>Disabled</Chip>
            </div>
          </Section>
        </Panel>

        <Panel>
          <Section title="Fields">
            <div className="gallery-col">
              <TextField value={text} onChange={setText} placeholder="Type here" />
              <TextField value="Wrong" invalid onChange={() => {}} />
              <TextField value="" placeholder="With an icon" icon={FolderOpen} onChange={() => {}} />
              <SearchField value={search} onChange={setSearch} placeholder="Search settings" />
              <CodeField label="Code" value={code} onChange={setCode} colours={colours} className="gallery-code" />
              <CodeField label="Code with a mistake" value={code} onChange={setCode} colours={colours} errorLine={3} invalid className="gallery-code" />
              <TextArea label="Message" value="" rows={2} placeholder="A message: Enter sends it" onEnter={() => {}} />
              <TextArea label="Commands" value={'foot\nfirefox'} rows={2} onCommit={() => {}} />
              <div className="gallery-row">
                <Select label="Quality" value={choice} onChange={setChoice} options={[['auto', 'Automatic'], ['lossless', 'Lossless'], ['low', 'Low bandwidth']]} />
                <Select label="Disabled" value="auto" onChange={() => {}} disabled options={[['auto', 'Disabled']]} />
              </div>
              <div className="gallery-row">
                <Toggle label="On" value={on} onChange={setOn} />
                <Toggle label="Off" value={!on} onChange={(v) => setOn(!v)} />
                <Toggle label="Disabled" value disabled onChange={() => {}} />
              </div>
              <div className="gallery-row"><KeyField label="Keys" value={keys} onChange={setKeys} /><KeyField label="Empty" value="" onChange={() => {}} /></div>
              <Slider label="Volume" value={vol} onChange={setVol} format={(v) => `${v}%`} />
              <Tabs label="Example" value={tab} onChange={setTab} options={[{ value: 'one', label: 'Windows' }, { value: 'two', label: 'Apps' }, { value: 'three', label: 'Files' }]} />
              <Tabs label="Small" size="sm" value={tab} onChange={setTab} options={[{ value: 'one', label: 'Day' }, { value: 'two', label: 'Week' }, { value: 'three', label: 'Month' }]} />
              <Tabs label="Full width" full value={tab} onChange={setTab} options={[{ value: 'one', label: 'Left' }, { value: 'two', label: 'Right' }]} />
            </div>
          </Section>
        </Panel>

        <Panel>
          <Section title="Prose" description="What an assistant writes: Markdown, drawn as text.">
            <Prose text={'### Costs\nDecember comes to **898**, in `D5`. More at https://example.org/costs.\n\n- Rent: 820\n- Power: 78\n\n| Month | Total |\n|---|---|\n| November | 891 |\n| December | 898 |\n\n```\nsoffice --convert-to pdf costs.ods\n```'} />
          </Section>
        </Panel>

        <Panel>
          <Section title="Setting rows" description="With a search's words marked.">
            <SettingRow id="g-restore" label="Restore after a crash" description="Start a session that crashed or was shut down again, with its apps and windows" highlight="restore crash">
              <Select label="Restore after a crash" value="ask" onChange={() => {}} options={[['ask', 'Ask'], ['always', 'Always'], ['never', 'Never']]} />
            </SettingRow>
            <SettingRow label="X11 apps" description="Run apps made for X11 through Xwayland" badge={<Badge>System default</Badge>}>
              <Toggle label="X11 apps" value onChange={() => {}} />
            </SettingRow>
            <Fold title="More settings" count={1} open={groups.more} onToggle={(o) => setGroups({ ...groups, more: o })}>
              <SettingRow label="Rarely changed" description="Folded away until it’s needed"><Badge>Default</Badge></SettingRow>
            </Fold>
            <SettingRow label="Shown after following a link" description="A row a link led to" target>
              <Toggle label="Example" value={false} onChange={() => {}} />
            </SettingRow>
            <SettingRow label="Port" description="Where WebDE listens" badge={<Badge>set by the system</Badge>}
              disabledReason="The system sets this when WebDE is started: change it there">
              <TextField value="8080" onChange={() => {}} disabled />
            </SettingRow>
            <SettingRow label="Wallpaper" description="With something at the end of its name" aside={<Button size="sm" variant="plain">Browse…</Button>}>
              <Toggle label="Wallpaper" value onChange={() => {}} />
            </SettingRow>
          </Section>
        </Panel>

        <Panel>
          <Section title="Lists">
            <List label="Example list">
              {[{ t: 'Terminal', s: 'foot', i: AppWindow }, { t: 'Files', s: 'Browse your folders', i: FolderOpen }, { t: 'Settings', s: 'WebDE', i: Settings }].map((x, n) => (
                <ListItem key={x.t} icon={x.i} title={x.t} subtitle={x.s} selected={picked === n} onClick={() => setPicked(n)} highlight={search}
                  trailing={n === 0 ? <Badge tone="ok">2</Badge> : undefined} />
              ))}
              <ListItem icon={Terminal} title="Terminal with a description" badge={<Badge tone="accent">New</Badge>}
                description="A longer description that wraps onto a second line and then stops there, cut short with an ellipsis when it goes on for longer than that." onClick={() => {}} />
              <ListItem icon={AppWindow} title="Disabled" subtitle="Can't be picked" disabled onClick={() => {}} />
            </List>
            <EmptyState icon={SearchX} title="No apps match “qwerty”">Try another name, or a command line.</EmptyState>
            <EmptyState icon={Layers} title="No sessions are running" action={<Button variant="primary" icon={Plus}>New session</Button>}>Start one to open apps.</EmptyState>
          </Section>
        </Panel>

        <Panel className="gallery-wide">
          <Section title="Layout" description="A window's side navigation (NavList) beside its content, with a toolbar and a footer (SidebarLayout, Toolbar); groups of rows that fold (ListGroup). The narrow one is how they look on a phone: the places become a strip.">
            <div className="gallery-layouts">
              {[false, true].map((narrow) => (
                <div key={String(narrow)} className={narrow ? 'gallery-frame narrow' : 'gallery-frame'}>
                  <SidebarLayout
                    sidebar={<NavList label={narrow ? 'Places (narrow)' : 'Places'} value={place} onChange={setPlace}
                      header={<SearchField value={search} onChange={setSearch} placeholder="Search" aria-label="Search" />}
                      footer="workstation.local"
                      items={[
                        { id: 'apps', label: 'Apps', icon: AppWindow },
                        { id: 'sound', label: 'Sound', icon: Volume2, links: [{ id: 'volume', label: 'Volume' }, { id: 'devices', label: 'Devices' }] },
                        { id: 'network', label: 'Network', icon: Wifi, gap: true, badge: <Badge tone="accent">1</Badge> },
                        { id: 'notify', label: 'Notifications', icon: Bell },
                      ]} />}
                    toolbar={<Toolbar className="gallery-toolbar" start={<strong>Running apps</strong>} end={<><IconButton icon={Plus} size="sm" label="Add" /><IconButton icon={Settings} size="sm" label="Options" /></>} />}
                    footer={<div className="gallery-layout-foot k-weak">Footer: a save bar, a status line</div>}
                    bodyClassName="gallery-layout-body">
                    <ListGroup title="With windows" count={2} open={groups.windows} onToggle={(o) => setGroups({ ...groups, windows: o })}>
                      <ListItem icon={Terminal} title="Terminal" subtitle="2 windows" onClick={() => {}} />
                      <ListItem icon={FolderOpen} title="Files" subtitle="1 window" onClick={() => {}} />
                    </ListGroup>
                    <ListGroup title="Running in the background" count={1} open={groups.background} onToggle={(o) => setGroups({ ...groups, background: o })}>
                      <ListItem icon={Volume2} title="Music player" subtitle="In the tray" onClick={() => {}} />
                    </ListGroup>
                    <ListGroup title="A heading that doesn't fold" media={<Icon icon={Monitor} size="sm" />}>
                      <ListItem icon={Settings} title="Settings" subtitle="WebDE" onClick={() => {}} />
                    </ListGroup>
                  </SidebarLayout>
                </div>
              ))}
            </div>
          </Section>
        </Panel>

        <Panel className="gallery-wide">
          <Section title="Choosers" description="Cards with pictures drawn from real components (OptionCards with Miniature), cards with words, compact ones; colours (Swatches); levels (SliderRow); a part of a picture (AreaSelect); title bars (TitleBar), in front and behind.">
            <div className="gallery-choosers">
              <OptionCards label="Theme" value={mode} onChange={setMode} columns={2}
                options={(['dark', 'light'] as const).map((m) => ({ value: m, label: m === 'dark' ? 'Dark' : 'Light', preview: (
                  <Miniature width={240} height={120} fit label={`The ${m} theme`}>
                    <div className={cls('gallery-mini', m === 'dark' ? 'k-dark' : 'k-light')}>
                      <TitleBar title="Files" icon={<Icon icon={FolderOpen} size={14} />} focused buttons={{ style: btnStyle, placement }} />
                      <div className="gallery-mini-body"><Toggle label="On" value onChange={() => {}} /><Button size="sm" variant="primary">Save</Button></div>
                    </div>
                  </Miniature>
                ) }))} />
              <OptionCards label="Window button style" value={btnStyle} onChange={setBtnStyle} columns={2}
                options={(['icons', 'circles'] as const).map((v) => ({ value: v, label: v === 'icons' ? 'Icons' : 'Coloured circles', preview: (
                  <Miniature width={232} height={32} scale={0.75} label={`Window buttons as ${v}`}>
                    <TitleBar title="Files" icon={<Icon icon={FolderOpen} size={14} />} focused buttons={{ style: v, placement }} />
                  </Miniature>
                ) }))} />
              <OptionCards label="Window button placement" value={placement} onChange={setPlacement} columns={2}
                options={(['left', 'right'] as const).map((v) => ({ value: v, label: v === 'left' ? 'Left' : 'Right', preview: (
                  <Miniature width={232} height={32} scale={0.75} label={`Window buttons on the ${v}`}>
                    <TitleBar title="Files" icon={<Icon icon={FolderOpen} size={14} />} focused buttons={{ style: btnStyle, placement: v }} />
                  </Miniature>
                ) }))} />
              <OptionCards label="Wallpaper (removable)" value={wall} onChange={setWall} minWidth={112}
                options={walls.map((w) => ({ value: w.value, label: w.name, editable: w.value === 'dusk', preview: <span className="gallery-wallpaper" style={{ background: wallpaperCss(w.value) }} /> }))}
                onEdit={() => {}} onRemove={(v) => { const left = without(walls, wall, v); setWalls(left.list); setWall(left.current); }} />
              <OptionCards label="Quality" value={choice} onChange={setChoice}
                options={[{ value: 'auto', label: 'Automatic', description: 'Lossless when the connection allows.', icon: Monitor },
                  { value: 'lossless', label: 'Lossless', description: 'Every pixel exact.', icon: Check },
                  { value: 'low', label: 'Low bandwidth', description: 'Not on this connection.', icon: Wifi, disabled: true }]} />
              <OptionCards label="Quality (compact)" look="compact" columns={2} value={choice} onChange={setChoice}
                options={[{ value: 'auto', label: 'Automatic', description: 'Lossless when it can be', icon: Monitor }, { value: 'lossless', label: 'Lossless', description: 'Every pixel exact', icon: Check }]} />
              <Swatches label="Accent" value={accent} colors={ACCENTS} onChange={setAccent} custom />
              <div className="gallery-area"><AreaSelect label="Area" value={area} onChange={setArea} describe={(a) => `${Math.round(a.w)} × ${Math.round(a.h)}`} /></div>
              <div className="gallery-levels">
                <SliderRow label="All apps" value={vol} onChange={setVol} format={(v) => `${v}%`} max={150} warnAbove={100} muted={false} onMute={() => {}} />
                <SliderRow media={<Icon icon={AppWindow} size={24} />} label="Firefox" detail="A video" value={levels.firefox} max={150} warnAbove={100} format={(v) => `${v}%`}
                  onChange={(v) => setLevels({ ...levels, firefox: v })} muted={false} onMute={() => {}} />
                <SliderRow media={<Icon icon={Volume2} size={24} />} label="Music, louder than 100 %" value={levels.music} max={150} warnAbove={100} format={(v) => `${v}%`}
                  onChange={(v) => setLevels({ ...levels, music: v })} muted={false} onMute={() => {}} />
                <SliderRow media={<Icon icon={Terminal} size={24} />} label="Terminal, muted" value={40} format={(v) => `${v}%`} onChange={() => {}}
                  muted={levels.muted} onMute={(m) => setLevels({ ...levels, muted: m })} />
              </div>
              <div className="gallery-col gallery-titlebars">
                {(['icons', 'circles'] as const).flatMap((st) => (['left', 'right'] as const).map((pl) => (
                  <TitleBar key={st + pl} title={`${st === 'icons' ? 'Icons' : 'Circles'} on the ${pl}${pl === 'right' ? ', behind' : ''}`} icon={<Icon icon={Terminal} size={14} />}
                    focused={pl === 'left'} buttons={{ style: st, placement: pl }} />
                )))}
              </div>
            </div>
          </Section>
        </Panel>

        <Panel>
          <Section title="Data" description="Facts (Stats), a state among them (Notice), how far something is, or only that it goes on (Progress), a graph over time (one series, or a pair), resources (Meter, as a list's options and wider), a sortable table with groups that fold and shaded cells (DataTable), a month (Calendar).">
            <Stats items={[{ label: 'Frames', value: '60 fps' }, { label: 'Received', value: '1.2 MiB/s' }, { label: 'Latency', value: '14 ms, congested' }]} />
            <Notice title="The GPU is full">Lower the game’s graphics settings, or the streaming resolution.</Notice>
            <Notice tone="critical" title="The disk is full" />
            <Progress label="Downloading Goose" value={0.42} detail="24 of 57 MB"><Button size="sm">Cancel</Button></Progress>
            <Progress label="Installing Codex" value={null} />
            <Stats look="plain" items={[{ label: 'Utilization', value: '21%' }, { label: 'Processes', value: 312 }, { label: 'Up for', value: '3 days' }, { label: 'Speed', value: '3.4 GHz' }]} />
            <Graph series={[{ values: WAVE }]} length={40} max={100} grid label="Example graph" />
            <Graph series={[{ values: WAVE }, { values: WAVE2, tone: 'second' }]} length={40} height={40} label="Example pair" />
            <div className="gallery-meters" role="listbox" aria-label="Resources">
              <Meter label="CPU" value="21%  3.40 GHz" series={[{ values: WAVE }]} length={40} max={100} selected={meter === 'cpu'} onSelect={() => setMeter('cpu')} />
              <Meter label="Network" value="↓ 1.2 Mbit/s  ↑ 80 kbit/s" series={[{ values: WAVE }, { values: WAVE2, tone: 'second' }]} length={40} selected={meter === 'net'} onSelect={() => setMeter('net')} />
            </div>
            <Meter size="md" label="Memory" value="6.1 GiB of 16 GiB" detail="38 % in use" series={[{ values: WAVE }]} length={40} max={100} />
            <DataTable label="Example table" className="gallery-table-box" rowKey={(r) => r.n} selected={picked === 1 ? ROWS[0].n : null} onSelect={() => setPicked(1)}
              columns={[
                { id: 'n', label: 'Name', sortable: true, value: (r) => r.n },
                { id: 'c', label: 'CPU', summary: '21%', align: 'end', width: '90px', sortable: true, heat: (r) => r.c / 25, value: (r) => `${r.c}%` },
              ]}
              sort={{ column: sortBy, dir: sortBy === 'n' ? 'asc' : 'desc' }} onSort={(c) => setSortBy(c as 'n' | 'c')}
              groups={[
                { key: 'apps', title: 'Apps', rows: [...ROWS].sort((a, b) => (sortBy === 'n' ? a.n.localeCompare(b.n) : b.c - a.c)), open: tableOpen, onToggle: setTableOpen },
                { key: 'none', title: 'Background processes', rows: [{ n: 'pipewire', c: 1 }] },
              ]} />
            <Calendar month={calMonth} onMonth={setCalMonth} today={TODAY} selected={calDay} onPick={setCalDay} />
          </Section>
        </Panel>

        <Panel>
          <Section title="Menus and overlays">
            <div className="gallery-row">
              <Button onClick={toggle}>Popover</Button>
              <Button onContextMenu={(e) => { e.preventDefault(); setMenuAt({ x: e.clientX, y: e.clientY }); }} onClick={(e) => setMenuAt({ x: e.clientX, y: e.clientY })}>Context menu</Button>
              <Button variant="primary" onClick={() => setDialog(true)}>Dialog</Button>
              <Button onClick={(e) => setCoach(e.currentTarget)}>Coachmark</Button>
            </div>
            <div className="gallery-menu"><Menu items={MENU} onDone={() => {}} label="Example menu" /></div>
          </Section>
        </Panel>

        <Panel>
          <Section title="Drop target">
            <DropTarget icon={Download} title="Download to this device" detail="holiday pictures 2026.zip" onDrop={() => {}} />
          </Section>
        </Panel>

        <Panel>
          <Section title="Toasts">
            <div className="gallery-col">
              <Toast>Settings saved.</Toast>
              <Toast onClose={() => {}}>Couldn't start the session: no free display.</Toast>
              <Toast tone="critical" onClose={() => {}}>Xwayland stopped; starting it again.</Toast>
              <Toast tone="ok">Password changed.</Toast>
              <Toast tone="warning" icon={Wifi} action={{ label: 'Settings', onClick: () => {} }} onClose={() => {}}>The connection is slow: frames are sent at a lower quality.</Toast>
            </div>
          </Section>
        </Panel>

        <Panel className="gallery-wide">
          <Section title="Input" description="A field with suggestions (Combobox), a path that lists the folders as you type (PathField: Tab completes, / goes into one), and items to put in order (ReorderList: drag, or Alt with an arrow; widgets drag between the two bars).">
            <div className="gallery-grid">
              <div className="gallery-col">
                <Combobox label="Command" icon={Terminal} value={cmd} onChange={setCmd} highlightFirst={!!cmd}
                  suggestions={COMMANDS.filter((c) => cmd && c.startsWith(cmd)).map((c) => ({ value: c, label: <><b>{cmd}</b>{c.slice(cmd.length)}</>, icon: Terminal }))}
                  heading="Commands" onPick={(x) => setCmd(x.value)} />
                <PathField value={path} onChange={setPath} home="/home/you" list={listTree} onOpen={setOpened} />
                <p className="k-weak">{opened ? `Opened ${opened}` : 'Enter opens a folder.'}</p>
                <ReorderList label="Pinned apps" items={pinnedG.map((p) => ({ id: p, label: p, icon: p === 'Terminal' ? Terminal : p === 'Files' ? FolderOpen : AppWindow,
                  end: <IconButton size="sm" icon={X} label={`Unpin ${p}`} onClick={() => setPinnedG(pinnedG.filter((x) => x !== p))} /> }))}
                  onReorder={setPinnedG} onRemove={(id) => setPinnedG(pinnedG.filter((x) => x !== id))} />
              </div>
              <div className="gallery-col gallery-span">
                {(['top', 'bottom'] as const).map((b) => (
                  <ReorderList key={b} className="gallery-bar" direction="row" label={`The ${b} bar`} group="gallery-bars" name={b}
                    items={bars[b].map((w) => ({ id: w, label: ({ menu: 'Apps', tasks: 'Window list', spacer: 'Spacer', clock: 'Clock', tray: 'Tray' } as const)[w], icon: WIDGET_ICONS[w], grow: w === 'spacer' }))}
                    onReorder={(ids) => setBars({ ...bars, [b]: ids as typeof bars[typeof b] })}
                    onMoveOut={(id, to, at) => {
                      const w = id as keyof typeof WIDGET_ICONS, next = { ...bars, [b]: bars[b].filter((x) => x !== w) };
                      next[to] = [...next[to]]; next[to].splice(at, 0, w); setBars(next);
                    }} />
                ))}
              </div>
            </div>
          </Section>
        </Panel>

        <Panel className="gallery-wide">
          <Section title="Window cards" description="A window's still under its title: the one in front (or picked), another, and a minimized one.">
            <div className="gallery-row">
              <WindowCard title="~/Projects/WebDE — nix develop" icon={<Icon icon={Terminal} />} active still={<span className="gallery-still dark" />} onOpen={() => {}} onClose={() => {}} />
              <WindowCard title="WebDE design guide — Mozilla Firefox" icon={<Icon icon={AppWindow} />} still={<span className="gallery-still light" />} onOpen={() => {}} onClose={() => {}} />
              <WindowCard title="Downloads" icon={<Icon icon={FolderOpen} />} minimized still={<Icon icon={FolderOpen} size={40} />} onOpen={() => {}} onClose={() => {}} />
              <WindowCard title="A game" icon={<Icon icon={AppWindow} />} ownTab still={<span className="gallery-still dark" />} onOpen={() => {}} onClose={() => {}} />
            </div>
          </Section>
        </Panel>

        <Panel className="gallery-wide">
          <Section title="Shell pieces" description="Apps as tiles (Tile: small in the launcher, large on the phone, with a mark per window); quick settings with their state in words (ToggleTile); an app's notifications (NotificationCard); a bar of pending changes (ActionBar); a card in the middle of the screen (MessageCard).">
            <div className="gallery-row">
              <Tile size="sm" label="Terminal" media={<span className="gallery-app a" style={{ width: 36, height: 36 }}><Icon icon={Terminal} size={19} /></span>} running={1} selected={tileSel === 'sm'} onOpen={() => setTileSel('sm')} />
              <Tile label="Files" media={<span className="gallery-app b" style={{ width: 48, height: 48 }}><Icon icon={FolderOpen} size={26} /></span>} running={2} selected={tileSel === 'md'} onOpen={() => setTileSel('md')} />
              <Tile size="lg" label="Web browser" media={<span className="gallery-app c" style={{ width: 56, height: 56 }}><Icon icon={AppWindow} size={30} /></span>} selected={tileSel === 'lg'} onOpen={() => setTileSel('lg')} />
              <Tile label="A long app name that wraps onto a second line" media={<span className="gallery-app b" style={{ width: 48, height: 48 }}><Icon icon={FolderOpen} size={26} /></span>} onOpen={() => {}} />
            </div>
            <div className="gallery-row">
              <ToggleTile icon={Volume2} label="Sound" on={toggles.sound} state={toggles.sound ? 'On' : 'Off'} onChange={(v) => setToggles({ ...toggles, sound: v })} />
              <ToggleTile icon={Mic} label="Microphone" on={toggles.mic} state={toggles.mic ? 'On' : 'Off'} onChange={(v) => setToggles({ ...toggles, mic: v })} />
              <ToggleTile icon={Settings} label="Settings" onChange={() => {}} />
              <ToggleTile icon={Wifi} label="Disabled" on={false} state="Not available" disabled onChange={() => {}} />
            </div>
            <div className="gallery-grid">
              <NotificationCard app="Mail" time="2 min ago" icon={<span className="gallery-app a" style={{ width: 32, height: 32 }}><Icon icon={Bell} size={17} /></span>} title="Dana: Lunch tomorrow?" body={"I found a new place near the office.\nShall we try it?"}
                actions={[{ id: 'reply', label: 'Reply' }, { id: 'later', label: 'Later' }]} onAction={() => {}} onClose={() => {}} onOpen={() => {}} />
              <NotificationCard app="Backups" icon={<span className="gallery-app b" style={{ width: 32, height: 32 }}><Icon icon={Layers} size={17} /></span>} title="The backup failed" body="The disk is full." urgent onClose={() => {}} />
            </div>
            <ActionBar message={<><b>1 system setting changed</b> <span className="k-weak">It applies to new sessions once saved.</span></>}
              actions={<><Button>Discard</Button><Button variant="primary">Save</Button></>} />
            <ActionBar tone="warning" message="3 processes selected" actions={<Button variant="danger">End them</Button>} />
            <div className="gallery-message">
              <MessageCard icon={CircleStop} title="“Session 1” stopped" soft
                actions={<><Button variant="primary">Start it again</Button><Button>Close</Button></>}>
                <p>Its apps were closed. Start it again to open them.</p>
              </MessageCard>
            </div>
          </Section>
        </Panel>

        <Panel className="gallery-wide">
          <Section title="Accent contrast" description="Text on the accent, and the accent as text on panels, for each preset in both modes (4.5:1 is the minimum for text).">
            <table className="gallery-table">
              <thead><tr><th>Accent</th><th>On it (dark)</th><th>As text, dark</th><th>As text, light</th></tr></thead>
              <tbody>
                {ACCENTS.map(({ color: a, name }) => {
                  const d = accentColors(a, true), l = accentColors(a, false);
                  const ratio = (fg: string, bg: string) => contrast(parseHex(fg)!, parseHex(bg)!).toFixed(1);
                  return (
                    <tr key={a}>
                      <td><span className="gallery-swatch" style={{ background: a }} />{name} <span className="k-weak">{a}</span></td>
                      <td><span className="gallery-chip" style={{ background: a, color: d.onAccent }}>Save</span> {ratio(d.onAccent, a)}:1</td>
                      <td><span className="gallery-chip" style={{ background: '#1d1d26', color: d.accentText }}>Link</span> {ratio(d.accentText, '#1d1d26')}:1</td>
                      <td><span className="gallery-chip" style={{ background: '#fafafc', color: l.accentText }}>Link</span> {ratio(l.accentText, '#fafafc')}:1</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Section>
        </Panel>
      </div>

      {anchor && <Popover anchor={anchor} onClose={close} label="Example popover">
        <div style={{ padding: 'var(--space-2)', width: 260 }}>
          <Section title="A popover"><p className="k-weak">Escape or a click outside closes it; the keyboard goes back to the app.</p><SearchField value="" onChange={() => {}} autoFocus /></Section>
        </div>
      </Popover>}
      {menuAt && <ContextMenu x={menuAt.x} y={menuAt.y} items={MENU} onClose={() => setMenuAt(null)} />}
      {coach && <Coachmark target={coach} title="Start an app" step={{ at: 1, of: 6 }} onClose={() => setCoach(null)}
        actions={<><Button variant="plain" onClick={() => setCoach(null)}>Back</Button><Button variant="primary" data-autofocus onClick={() => setCoach(null)}>Next</Button></>}>
        Search for an app, or type a command to run.
      </Coachmark>}
      {dialog && <Dialog title="End “Session 1”?" onClose={() => setDialog(false)}
        actions={<><Button onClick={() => setDialog(false)}>Cancel</Button><Button variant="danger" onClick={() => setDialog(false)}>End session</Button></>}>
        <p>Its apps will be closed, in every tab.</p>
      </Dialog>}
      <p className="gallery-foot k-weak"><Icon icon={Settings} size="sm" /> Icons: Lucide, 2 px strokes, 14/16/20 px.</p>
    </div>
  );
}
