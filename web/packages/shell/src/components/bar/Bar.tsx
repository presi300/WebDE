// Bars (panels) on the screen edges, each a row of modules.

import './bar.css';
import { Pencil as PencilIcon, Plus as PlusIcon } from 'lucide-react';
import { manager } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { cls } from '@webde/kit';
import { shell, uid, useShell, type Bar as BarT, type BarWidget } from '../../shell/config';
import { AssistantButton } from '../Assistant';
import { openMenu } from '../ui';
import { openSettings } from '../WebApps';
import { MODULES, type ModuleProps } from './modules';

/** `inTitle`: it's in the title bar of WebDE's own window (installed as an
 * app), between the window's buttons; its empty parts move the window. */
export function Bar({ bar, inTitle }: { bar: BarT; inTitle?: boolean }) {
  const vertical = bar.edge === 'left' || bar.edge === 'right';
  useEmitter(manager);
  const s = manager.active;
  useEmitter(s);
  // Who else works here shows on the first bar, whatever widgets it has:
  // where its far side begins.
  const first = useShell().bars[0]?.id === bar.id;
  const at = bar.widgets.findLastIndex((w) => w.type === 'tasks' || w.type === 'spacer') + 1 || bar.widgets.length;
  const modules = bar.widgets.map((w) => <Module key={w.id} w={w} {...{ s, vertical, bar }} size={bar.size} />);
  if (first && s?.assistant?.on) modules.splice(at, 0, <AssistantButton key="assistant" s={s} iconOnly={vertical} />);
  return (
    <div className={cls('bar', 'panel', `edge-${bar.edge}`, vertical && 'vertical', inTitle && 'in-title')} data-panel
      style={vertical ? { width: bar.size } : { height: bar.size }}
      onContextMenu={(e) => {
        if ((e.target as Element).closest('button, input')) return;
        openMenu(e, [
          { label: 'Edit bars and widgets…', icon: PencilIcon, action: () => openSettings(undefined, 'bars') },
          { label: 'Add a bar', icon: PlusIcon, action: () => addBar() },
        ]);
      }}>
      {modules}
    </div>
  );
}

function Module({ w, ...rest }: { w: BarWidget } & Omit<ModuleProps, 'props'>) {
  const m = MODULES[w.type];
  if (!m) return null;
  // Options the widget doesn't set take the module's defaults.
  const props: Record<string, unknown> = {};
  for (const [k, o] of Object.entries(m.options || {})) props[k] = o.default;
  Object.assign(props, w.props);
  return <m.View {...rest} props={props} />;
}

export function addBar() {
  shell.update((c) => {
    const used = new Set(c.bars.map((b) => b.edge));
    const edge = (['top', 'bottom', 'left', 'right'] as const).find((e) => !used.has(e)) || 'top';
    c.bars.push({ id: uid(), edge, size: edge === 'left' || edge === 'right' ? 52 : 36, widgets: [{ id: uid(), type: 'spacer' }, { id: uid(), type: 'clock', props: { date: true } }] });
    return c;
  });
}
