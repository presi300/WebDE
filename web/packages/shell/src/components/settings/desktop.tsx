// Settings → Desktop & bars: the bars and their widgets, desktop icons and
// widgets.

import { useState } from 'react';
import { ChevronDown, ChevronUp, Plus, RotateCcw, X } from 'lucide-react';
import { Button, IconButton, List, ListItem, Panel, Select, Slider } from '../../kit';
import { DESKTOP_WIDGET_INFO, WIDGET_INFO, shell, uid, useShell, type BarWidgetType, type DesktopWidgetType, type Edge, type ShellConfig } from '../../shell/config';
import { addBar } from '../Bar';
import { addDesktopWidget } from '../Desktop';
import { AppIcon, confirmDialog } from '../ui';
import { setShell, shellSlider, shellToggle } from './controls';
import type { SettingDef } from './model';

const EDGES: [Edge, string][] = [['bottom', 'Bottom'], ['top', 'Top'], ['left', 'Left'], ['right', 'Right']];
const WIDGET_TYPES = Object.keys(WIDGET_INFO) as BarWidgetType[];

type BarConfig = ShellConfig['bars'][number];

function BarCard({ bar, index, bars }: { bar: BarConfig; index: number; bars: BarConfig[] }) {
  const [adding, setAdding] = useState<BarWidgetType>('clock');
  const update = (fn: (b: BarConfig) => void) => setShell((c) => { const b = c.bars.find((x) => x.id === bar.id); if (b) fn(b); });
  const move = (i: number, by: number) => update((b) => { [b.widgets[i + by], b.widgets[i]] = [b.widgets[i], b.widgets[i + by]]; });
  const others = bars.filter((b) => b.id !== bar.id);
  return (
    <Panel className="set-bar">
      <div className="set-bar-head">
        <b>Bar {index + 1}</b>
        <Select size="sm" value={bar.edge} options={EDGES} label={`Bar ${index + 1}: edge`} onChange={(v) => update((b) => { b.edge = v; })} />
        <Slider value={bar.size} min={28} max={72} label={`Bar ${index + 1}: size`} format={(v) => `${v} px`} onChange={(v) => update((b) => { b.size = v; })} />
        <span className="set-grow" />
        <Button size="sm" variant="danger" onClick={async () => {
          if (await confirmDialog('Remove this bar?', 'Its widgets are removed with it.', 'Remove', true)) setShell((c) => { c.bars = c.bars.filter((b) => b.id !== bar.id); });
        }}>Remove bar</Button>
      </div>
      <List label={`Widgets of bar ${index + 1}`}>
        {bar.widgets.map((wd, i) => {
          const info = WIDGET_INFO[wd.type];
          return (
            <ListItem key={wd.id} title={info?.name || wd.type} tooltip={info?.description}
              trailing={<>
                {info?.options && Object.entries(info.options).map(([k, o]) => {
                  const on = wd.props?.[k] !== undefined ? !!wd.props[k] : k === 'labels' || k === 'stats';
                  return <Button key={k} size="sm" variant="plain" active={on}
                    onClick={() => update((b) => { const x = b.widgets[i]; x.props = { ...(x.props || {}), [k]: !on }; })}>{o.label}</Button>;
                })}
                <IconButton size="sm" icon={ChevronUp} label="Move earlier" disabled={i === 0} onClick={() => move(i, -1)} />
                <IconButton size="sm" icon={ChevronDown} label="Move later" disabled={i === bar.widgets.length - 1} onClick={() => move(i, 1)} />
                {others.length > 0 && (
                  <Select size="sm" value="" label="Move to another bar" options={[['', 'Move to…'], ...others.map((b) => [b.id, `Bar ${bars.indexOf(b) + 1} (${b.edge})`] as const)]}
                    onChange={(to) => setShell((c) => {
                      const from = c.bars.find((b) => b.id === bar.id)!, dest = c.bars.find((b) => b.id === to)!;
                      dest.widgets.push(...from.widgets.splice(i, 1));
                    })} />
                )}
                <IconButton size="sm" icon={X} label="Remove" onClick={() => update((b) => { b.widgets.splice(i, 1); })} />
              </>} />
          );
        })}
      </List>
      <div className="set-add">
        <Select size="sm" value={adding} label="Widget to add" options={WIDGET_TYPES.map((k) => [k, WIDGET_INFO[k].name] as const)} onChange={setAdding} />
        <Button size="sm" icon={Plus} onClick={() => update((b) => { b.widgets.push({ id: uid(), type: adding }); })}>Add widget</Button>
        <span className="k-weak set-add-hint">{WIDGET_INFO[adding].description}</span>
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
          if (await confirmDialog('Reset bars?', 'Back to the default bar and widgets.', 'Reset')) setShell((c) => { c.bars = structuredClone(shell.defaults.bars); });
        }}>Reset to default</Button>
      </div>
    </div>
  );
}

function DesktopIcons() {
  const icons = useShell().desktop.icons;
  if (!icons.length) return <p className="k-weak">No icons yet.</p>;
  return (
    <List label="Desktop icons">
      {icons.map((i) => (
        <ListItem key={i.id} media={<AppIcon name={i.icon} label={i.name} size={20} />} title={i.name} subtitle={i.cmd}
          trailing={<IconButton size="sm" icon={X} label={`Remove ${i.name}`} onClick={() => setShell((c) => { c.desktop.icons = c.desktop.icons.filter((x) => x.id !== i.id); })} />} />
      ))}
    </List>
  );
}

function DesktopWidgets() {
  const widgets = useShell().desktop.widgets;
  const [type, setType] = useState<DesktopWidgetType>('clock');
  return (
    <div className="set-stack">
      {widgets.length > 0 && (
        <List label="Desktop widgets">
          {widgets.map((w) => (
            <ListItem key={w.id} title={DESKTOP_WIDGET_INFO[w.type]?.name || w.type}
              trailing={<IconButton size="sm" icon={X} label="Remove" onClick={() => setShell((c) => { c.desktop.widgets = c.desktop.widgets.filter((x) => x.id !== w.id); })} />} />
          ))}
        </List>
      )}
      <div className="set-add">
        <Select size="sm" value={type} label="Widget to add" options={(Object.keys(DESKTOP_WIDGET_INFO) as DesktopWidgetType[]).map((k) => [k, DESKTOP_WIDGET_INFO[k].name] as const)} onChange={setType} />
        <Button size="sm" icon={Plus} onClick={() => addDesktopWidget(type)}>Add widget</Button>
        <span className="k-weak set-add-hint">{DESKTOP_WIDGET_INFO[type].description}</span>
      </div>
    </div>
  );
}

export const desktop: SettingDef[] = [
  {
    id: 'bars', section: 'desktop', group: 'Bars', scope: 'shell', label: 'Bars and their widgets', layout: 'stacked',
    description: 'Bars sit on the screen edges; maximized windows fill the space between them. Right-click a bar for quick changes.',
    words: 'panel taskbar dock widgets tray clock window list edge',
    choices: WIDGET_TYPES.map((k) => WIDGET_INFO[k].name),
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
    description: 'Add apps from the app menu (right-click → Add to desktop) or by right-clicking the desktop; drag icons to arrange them',
    words: 'shortcuts launchers', Control: DesktopIcons,
  },
  {
    id: 'desktop.widgets', section: 'desktop', group: 'Desktop', scope: 'shell', label: 'Desktop widgets', layout: 'stacked',
    words: 'gadgets sticky note clock', choices: Object.values(DESKTOP_WIDGET_INFO).map((w) => w.name), Control: DesktopWidgets,
  },
];
