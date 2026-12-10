// Choices of how windows are streamed, named for people: Settings and the
// quick settings both offer them.

import { Gauge, Image as ImageIcon, Sparkles, Wifi } from 'lucide-react';
import type { Quality } from '@webde/client';
import type { LucideIcon } from '../kit';

/** Image quality, from automatic to the lightest. */
export const QUALITY: readonly { value: Quality; label: string; description: string; icon: LucideIcon }[] = [
  { value: 'auto', label: 'Automatic', description: 'Lossless when the connection allows, lighter when it doesn’t.', icon: Gauge },
  { value: 'lossless', label: 'Lossless', description: 'Every pixel exact. Games get far fewer frames.', icon: ImageIcon },
  { value: 'balanced', label: 'Balanced', description: 'Lossy while things change, then sharpened.', icon: Sparkles },
  { value: 'low', label: 'Low bandwidth', description: 'Strong compression, for slow connections.', icon: Wifi },
];
