// Files an app copied or drags, brought to this device. A page can't put
// files on the browser's clipboard or drag them out, so it offers to
// download them instead; not in the kiosk, which has them already.

import { kiosk } from './kiosk';
import { toasts } from './store';

/** What the session says of them. `id`: good for one download, for ten
 * minutes. */
export interface OfferedFiles { id: string; name: string; count: number }

/** In a few words: the file's name, or how many there are. */
export const describeFiles = (f: OfferedFiles) => (f.count === 1 ? f.name : `${f.count} files`);

export function downloadFiles(f: OfferedFiles) {
  const a = document.createElement('a');
  a.href = `/api/downloads/${encodeURIComponent(f.id)}`;
  // (The server names it; without this a failure would replace the page.)
  a.download = '';
  a.click();
}

/** Say that they're copied, with a button to download them. False where
 * there's no point in that. */
export function offerCopied(f: OfferedFiles): boolean {
  if (kiosk) return false;
  toasts.show(`${f.count === 1 ? `“${f.name}”` : describeFiles(f)} copied.`, 10_000, 'neutral', { label: 'Download', run: () => downloadFiles(f) });
  return true;
}
