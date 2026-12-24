// Settings → Desktop & bars: the bars and their widgets, desktop icons and
// widgets.

import { useState } from 'react';
import { Plus, RotateCcw, X } from 'lucide-react';
import { Button, Chip, IconButton, List, ListItem, Panel, ReorderList, Select, Slider } from '../../kit';
import { shell, uid, useShell, type BarWidgetType, type Edge, type ShellConfig } from '../../shell/config';
import { addBar, MODULES, option } from '../bar';
import { removeWidget, type Place } from '../widgets/model';
import { SIZE_NAMES, sizeOf, WIDGETS } from '../widgets/registry';
import { picker } from '../widgets/state';
import { AppIcon, confirmDialog } from '../ui';
import { setShell, shellSlider, shellToggle } from './controls';
import type { SettingDef } from './model';

const EDGES: [Edge, string][] = [['bottom', 'Bottom'], ['top', 'Top'], ['left', 'Left'], ['right', 'Right']];
const WIDGET_TYPES = Object.keys(MODULES) as BarWidgetType[];

type BarConfig = ShellConfig['bars'][number];

function BarCard({ bar, index, bars }: { bar: BarConfig; index: number; bars: BarConfig[] }) {
  const [adding, setAdding] = useState<BarWidgetType>('clock');
  const update = (fn: (b: BarConfig) => void) => setShell((c) => { const b = c.bars.find((x) => x.id === bar.id); if (b) fn(b); });
  const others = bars.filter((b) => b.id !== bar.id);
  return (
    <Panel className="set-bar">
      <div className="set-bar-head">
        <b>Bar {index + 1}</b>
        <Select size="sm" value={bar.edge} options={EDGES} label={`Bar ${index + 1}: edge`} onChange={(v) => update((b) => { b.edge = v; })} />
        <Slider value={bar.size} min={28} max={72} label={`Bar ${index + 1}: size`} format={(v) => `${v} px`} onChange={(v) => update((b) => { b.size = v; })} />
        <span className="set-grow" />
        <Button size="sm" variant="danger" onClick={async () => {
          if (await confirmDialog('Remove this bar?', 'The widgets on this bar are removed too.', 'Remove', true)) setShell((c) => { c.bars = c.bars.filter((b) => b.id !== bar.id); });
        }}>Remove bar</Button>
      </div>
      <ReorderList label={`Widgets of bar ${index + 1}`} group="bar-widgets" name={bar.id}
        onReorder={(ids) => update((b) => { b.widgets = ids.map((x) => b.widgets.find((w) => w.id === x)!); })}
        onRemove={(id) => update((b) => { b.widgets = b.widgets.filter((w) => w.id !== id); })}
        onMoveOut={(id, to, at) => setShell((c) => {
          const from = c.bars.find((b) => b.id === bar.id), dest = c.bars.find((b) => b.id === to);
          const i = from?.widgets.findIndex((w) => w.id === id) ?? -1;
          if (from && dest && i >= 0) dest.widgets.splice(at, 0, ...from.widgets.splice(i, 1));
        })}
        items={bar.widgets.map((wd, i) => {
          const info = MODULES[wd.type];
          return {
            id: wd.id, label: info?.name || wd.type, detail: info?.description,
            end: <>
              {info?.options && Object.entries(info.options).map(([k, o]) => {
                const on = option(wd.type, wd.props, k);
                return <Chip key={k} on={on}
                  onChange={(v) => update((b) => { const x = b.widgets[i]; x.props = { ...(x.props || {}), [k]: v }; })}>{o.label}</Chip>;
              })}
              {others.length > 0 && (
                <Select size="sm" value="" label="Move to another bar" options={[['', 'Move to…'], ...others.map((b) => [b.id, `Bar ${bars.indexOf(b) + 1} (${b.edge})`] as const)]}
                  onChange={(to) => setShell((c) => {
                    const from = c.bars.find((b) => b.id === bar.id)!, dest = c.bars.find((b) => b.id === to)!;
                    dest.widgets.push(...from.widgets.splice(i, 1));
                  })} />
              )}
              <IconButton size="sm" icon={X} label={`Remove ${info?.name || wd.type}`} onClick={() => update((b) => { b.widgets.splice(i, 1); })} />
            </>,
          };
        })} />
      <div className="set-add">
        <Select size="sm" value={adding} label="Widget to add" options={WIDGET_TYPES.map((k) => [k, MODULES[k].name] as const)} onChange={setAdding} />
        <Button size="sm" icon={Plus} onClick={() => update((b) => { b.widgets.push({ id: uid(), type: adding }); })}>Add widget</Button>
        <span className="k-weak set-add-hint">{MODULES[adding].description}</span>
      </div>
    </Panel>
  );
}

function Bars() {
  const bars = useShell().bars;
  return (
    <div className="set-stack">
      {bars.map((bar, i) => <BarCard key={bar.id} bar={bar} index={i} bars={bars} />)}
      <div className="set-actions">
        <Button variant="primary" icon={Plus} onClick={addBar}>Add bar</Button>
        <Button icon={RotateCcw} onClick={async () => {
          if (await confirmDialog('Reset bars?', 'Your bars and their widgets are replaced with the default bar.', 'Reset')) setShell((c) => { c.bars = structuredClone(shell.defaults.bars); });
        }}>Reset bars…</Button>
      </div>
    </div>
  );
}

function DesktopIcons() {
  const icons = useShell().desktop.icons;
  if (!icons.length) return <p className="k-weak">There are no icons on the desktop.</p>;
  return (
    <List label="Desktop icons">
      {icons.map((i) => (
        <ListItem key={i.id} media={<AppIcon name={i.icon} label={i.name} size={20} />} title={i.name} subtitle={i.cmd}
          trailing={<IconButton size="sm" icon={X} label={`Remove ${i.name}`} onClick={() => setShell((c) => { c.desktop.icons = c.desktop.icons.filter((x) => x.id !== i.id); })} />} />
      ))}
    </List>
  );
}

/** The widgets of a place, to remove; adding goes through the picker. */
function Widgets({ place, label }: { place: Place; label: string }) {
  const widgets = useShell()[place].widgets;
  return (
    <div className="set-stack">
      {widgets.length > 0 && (
        <List label={label}>
          {widgets.map((w) => {
            const def = WIDGETS[w.type], name = def?.name ?? w.type;
            return <ListItem key={w.id} icon={def?.icon} title={name} subtitle={[def && SIZE_NAMES[sizeOf(w, def)], w.pinned && 'stays on screen'].filter(Boolean).join(', ')}
              trailing={<IconButton size="sm" icon={X} label={`Remove ${name}`} onClick={() => removeWidget(place, w.id)} />} />;
          })}
        </List>
      )}
      <div className="set-actions"><Button icon={Plus} onClick={() => picker.open(place)}>Add widgets…</Button></div>
    </div>
  );
}

const WIDGET_NAMES = Object.values(WIDGETS).map((w) => w.name);

export const desktop: SettingDef[] = [
  {
    id: 'bars', section: 'desktop', group: 'Bars', scope: 'shell', label: 'Bars and their widgets', layout: 'stacked',
    description: 'Bars sit at the edges of the screen, and maximized windows fill the space between them. You can also right-click a bar to change it.',
    words: 'panel taskbar dock widgets tray clock window list edge',
    choices: WIDGET_TYPES.map((k) => MODULES[k].name),
    Control: Bars,
  },
  {
    id: 'desktop.showIcons', section: 'desktop', group: 'Desktop', scope: 'shell', label: 'Show icons on the desktop', words: 'shortcuts launchers',
    ...shellToggle((c) => c.desktop.showIcons, (c, v) => { c.desktop.showIcons = v; }),
  },
  {
    id: 'desktop.iconSize', section: 'desktop', group: 'Desktop', scope: 'shell', label: 'Icon size', words: 'desktop icons big small',
    ...shellSlider((c) => c.desktop.iconSize, (c, v) => { c.desktop.iconSize = v; }, 32, 96, 4, (v) => `${v} px`),
  },
  {
    id: 'desktop.icons', section: 'desktop', group: 'Desktop', scope: 'shell', label: 'Desktop icons', layout: 'stacked',
    description: 'To add an app, right-click it in the app menu and choose Add to the desktop. Drag icons to arrange them.',
    words: 'shortcuts launchers', Control: DesktopIcons,
  },
  {
    id: 'desktop.widgets', section: 'desktop', group: 'Desktop', scope: 'shell', label: 'Desktop widgets', layout: 'stacked',
    description: 'Drag widgets anywhere on the desktop. Point at a widget to see its settings button.',
    words: 'gadgets sticky note clock', choices: WIDGET_NAMES, Control: () => <Widgets place="desktop" label="Desktop widgets" />,
  },
  {
    id: 'overlay.widgets', section: 'desktop', group: 'Desktop', scope: 'shell', label: 'Widgets over games', layout: 'stacked',
    description: 'Press Super+G to show these over a game or another full-screen window. Widgets set to stay on screen remain visible while you play.',
    words: 'gadgets overlay full screen fps', choices: WIDGET_NAMES, Control: () => <Widgets place="overlay" label="Widgets over games" />,
  },
];
