// What's playing, with the same player as the bar's.

import { Music } from 'lucide-react';
import { useEmitter } from '@webde/client/react';
import { Icon } from '@webde/kit';
import { MediaCard } from '../bar/Media';
import type { WidgetProps } from './model';

export function NowPlaying({ s }: WidgetProps) {
  useEmitter(s);
  const p = s?.media.find((x) => x.status === 'Playing') ?? s?.media[0];
  if (s && p) return <MediaCard s={s} p={p} />;
  return (
    <div className="media-card">
      <div className="media-art"><Icon icon={Music} size="lg" className="k-weak" /></div>
      <div className="w-col"><b>Nothing playing</b><small className="k-weak">Music and videos from apps and browser tabs appear here.</small></div>
    </div>
  );
}
