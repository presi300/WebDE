// Adding widgets: each kind as it will look (real ones, drawn small), by
// category or searched, then its size. Loaded when it's first opened.

import { useState } from 'react';
import { CloudSun, LayoutGrid, Clock, Activity, Music, Plus, SearchX, StickyNote } from 'lucide-react';
import { Button, Dialog, EmptyState, Miniature, NavList, OptionCards, SearchField, Tabs } from '@webde/kit';
import type { WidgetSize } from '../../shell/config';
import { WidgetLook } from './Board';
import { addWidget, type Category, type Place } from './model';
import { SIZE_NAMES, WIDGETS } from './registry';
import { picker } from './state';

const CATEGORIES: { id: 'all' | Category; label: string; icon: typeof Clock }[] = [
  { id: 'all', label: 'All', icon: LayoutGrid }, { id: 'time', label: 'Time', icon: Clock }, { id: 'weather', label: 'Weather', icon: CloudSun },
  { id: 'system', label: 'System', icon: Activity }, { id: 'media', label: 'Media', icon: Music }, { id: 'notes', label: 'Notes', icon: StickyNote },
];

/** What a sample is drawn on: the widest and the tallest widget, in px. */
const STAGE = { width: 368, height: 192 };
const LARGE = 0.52;

function Sample({ type }: { type: string }) {
  const def = WIDGETS[type], size = def.sizes[0];
  return (
    <Miniature width={STAGE.width} height={STAGE.height} fit label={def.name} className="widget-sample">
      <div className="widget-stage" style={size === 'L' ? { zoom: LARGE } : undefined}>
        <WidgetLook type={type} def={def} given={{ size, props: { ...def.props, ...def.sampleProps }, set: () => {}, openSettings: () => {}, sample: true, over: true }} />
      </div>
    </Miniature>
  );
}

export default function AddWidgets({ place }: { place: Place }) {
  const [category, setCategory] = useState<'all' | Category>('all');
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState('');
  const [sizes, setSizes] = useState<Record<string, WidgetSize>>({});
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const found = Object.entries(WIDGETS).filter(([, d]) => {
    if (d.when?.() === false) return false;
    const text = `${d.name} ${d.description} ${d.words ?? ''}`.toLowerCase();
    // (Searching looks through all of them.)
    return words.length ? words.every((w) => text.includes(w)) : category === 'all' || d.category === category;
  });
  const type = found.some(([t]) => t === picked) ? picked : found[0]?.[0];
  const def = type ? WIDGETS[type] : undefined;
  const size = def && (sizes[type] ?? def.sizes[0]);
  const add = () => {
    if (!def || !size) return;
    addWidget(place, type, size);
    picker.close();
  };
  return (
    <Dialog title="Add widgets" size="lg" className="widget-picker" onClose={() => picker.close()}
      actions={def && size && <>
        <span className="widget-picked k-weak">{def.name}: {def.sizes.length > 1 ? 'choose a size and add it.' : 'available in one size.'} You can change its settings after adding it.</span>
        {def.sizes.length > 1 && <Tabs value={size} label="Size" options={def.sizes.map((v) => ({ value: v, label: SIZE_NAMES[v] }))} onChange={(v) => setSizes({ ...sizes, [type]: v })} />}
        <Button variant="primary" icon={Plus} onClick={add}>{place === 'desktop' ? 'Add to desktop' : 'Add over games'}</Button>
      </>}>
      <SearchField value={q} onChange={setQ} onEnter={add} placeholder="Search widgets" aria-label="Search widgets" autoFocus />
      <div className="widget-choices">
        <NavList items={CATEGORIES} value={words.length ? '' : category} label="Kinds of widgets" onChange={(id) => { setQ(''); setCategory(id as Category); }} />
        <div className="widget-cards">
          {type
            ? <OptionCards value={type} label="Widgets" columns={3} onChange={setPicked} options={found.map(([t, d]) => ({ value: t, label: d.name, description: d.description, preview: <Sample type={t} /> }))} />
            : <EmptyState icon={SearchX} title="No widgets match">Try another word, such as “time”, “disk” or “music”.</EmptyState>}
        </div>
      </div>
    </Dialog>
  );
}
