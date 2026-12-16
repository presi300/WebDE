// Choices of how windows are streamed, named for people: Settings and the
// quick settings both offer them.

import { Gauge, Gem, Scale, Sparkles, Wifi } from 'lucide-react';
import type { GamesQuality, Quality } from '@webde/client';
import type { LucideIcon } from '../../kit';

/** Picture quality, from automatic to the lightest. */
export const QUALITY: readonly { value: Quality; label: string; description: string; icon: LucideIcon }[] = [
  { value: 'auto', label: 'Automatic', description: 'The best picture the connection allows.', icon: Gauge },
  { value: 'best', label: 'Best', description: 'Up to 150 Mbit/s in games. For the kiosk and wired networks.', icon: Gem },
  { value: 'high', label: 'High', description: 'Up to 100 Mbit/s in games. For fast Wi-Fi.', icon: Sparkles },
  { value: 'balanced', label: 'Balanced', description: 'Up to 50 Mbit/s in games.', icon: Scale },
  { value: 'low', label: 'Data saver', description: 'Up to 10 Mbit/s in games. For slow or metered connections.', icon: Wifi },
];

/** The quality of games, videos and full-screen windows. */
export const GAMES_QUALITY: readonly { value: GamesQuality; label: string }[] = [{ value: 'same', label: 'Same as Quality' }, ...QUALITY];
