// The panel over a game (or anything else): how it arrives, what to change
// about it, and the widgets kept there. The game runs on behind it, not
// dimmed, so a change can be seen; the mouse and the keyboard are the
// panel's until it closes, a controller stays the game's.

import { useRef } from 'react';
import { Plus, SlidersHorizontal, X } from 'lucide-react';
import type { Session } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, cls, IconButton, Stats, Toggle, useDismiss, useOverlayFocus } from '@webde/kit';
import { shell, uid, useShell } from '../../shell/config';
import { SlowNotice } from '../Slowdown';
import { openSettings } from '../WebApps';
import { sentAs } from '../settings/streamChoices';
import { WidgetBoard } from '../widgets/Board';
import { MARGIN } from '../widgets/model';
import { picker } from '../widgets/state';
import { GAME_SETTINGS, ResetGames, ResetGameSetting } from './rows';
import { gameOf, gamePanel } from './state';
import './games.css';

const close = () => gamePanel.set(false);

function Figures({ s }: { s: Session }) {
  const kbit = s.stats.kbps * 8.192;
  return (
    <Stats look="plain" columns={2} className="game-figures" items={[
      { label: 'Frame rate', value: `${s.stats.fps} fps` },
      { label: 'Latency', value: s.net ? `${s.net.rtt_ms.toFixed(0)} ms` : '…' },
      { label: 'Received', value: kbit < 1000 ? `${kbit.toFixed(0)} kbit/s` : `${(kbit / 1000).toFixed(1)} Mbit/s` },
      { label: 'Sent as', value: sentAs(s) ?? 'Pictures' },
    ]} />
  );
}

/** The figures in one line, as a widget pinned over games: this is only the
 * short way to it. */
function KeepFigures() {
  const kept = useShell().overlay.widgets.some((w) => w.type === 'stats' && w.pinned);
  const set = (on: boolean) => shell.update((c) => {
    const { overlay } = c;
    const there = overlay.widgets.find((w) => w.type === 'stats' && w.size === 'XS');
    if (on && there) there.pinned = true;
    else if (on) overlay.widgets.push({ id: uid(), type: 'stats', size: 'XS', x: MARGIN, y: MARGIN, pinned: true });
    else overlay.widgets = overlay.widgets.filter((w) => !(w.type === 'stats' && w.size === 'XS')).map((w) => (w.type === 'stats' ? { ...w, pinned: false } : w));
    return c;
  });
  return <Toggle value={kept} label="Keep statistics on screen" onChange={set} />;
}

export default function GamePanel({ s, phone }: { s: Session; phone?: boolean }) {
  useEmitter(s);
  const ref = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  useOverlayFocus(ref);
  // (Its widgets' settings are outside it, and don't close it.)
  useDismiss(root, close, { outside: false });
  const game = gameOf(s);
  return (
    <div ref={root} className={cls('over-game', phone && 'phone')} data-overlay>
      {/* The game: a click on it is only the way back to it. */}
      <div className="over-catch" onPointerDown={close} onContextMenu={(e) => e.preventDefault()} />
      {!phone && <WidgetBoard place="overlay" />}
      <section ref={ref} className="game-panel k-panel" role="dialog" aria-label="Game settings" tabIndex={-1}>
        <header className="game-head">
          <span><h2>Game settings</h2><small className="k-weak">{game ? `${game.title || 'The game'} keeps running` : 'Applies when a window is full screen'}</small></span>
          <IconButton icon={X} label="Close" onClick={close} />
        </header>
        {/* All that scrolls, on a low screen: the title and the buttons stay. */}
        <div className="game-body">
          <Figures s={s} />
          <SlowNotice s={s} />
          {!phone && <div>
            <div className="game-row"><span>Keep statistics on screen</span><KeepFigures /></div>
            <div className="game-row"><span>Widgets over the game</span><Button size="sm" icon={Plus} onClick={() => picker.open('overlay')}>Add widgets…</Button></div>
          </div>}
          <div className="game-rows">
            {GAME_SETTINGS.map((g) => (
              <div key={g.key} className={cls('game-row', g.wide && 'wide')}>
                <span className="game-label">{g.label}<ResetGameSetting of={g} />{g.key === 'resolution' && <small className="k-weak">The game’s own resolution doesn’t change.</small>}</span>
                <g.Control />
              </div>
            ))}
          </div>
          <small className="k-weak">For games, videos and full-screen windows in this browser.</small>
        </div>
        <footer className="game-foot">
          <ResetGames />
          {s.ownWindow === null && <Button icon={SlidersHorizontal} onClick={() => { close(); openSettings(undefined, 'stream.own.games_quality'); }}>All settings</Button>}
        </footer>
      </section>
    </div>
  );
}
