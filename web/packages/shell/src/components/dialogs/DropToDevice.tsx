// While an app drags files: a place to drop them that downloads them to
// this device. At the bottom of the desktop, or at its top when the drag
// starts in the lower half, so it never appears under the pointer (where
// letting go would download what was only meant to be moved a little).

import { Download } from 'lucide-react';
import { describeFiles, downloadFiles, type Session } from '@webde/client';
import { DropTarget } from '@webde/kit';

export function DropToDevice({ files }: { files: NonNullable<Session['draggedFiles']> }) {
  const top = files.y > window.innerHeight / 2;
  return (
    <DropTarget className={top ? 'drop-to-device top' : 'drop-to-device'} icon={Download} title="Download to this device" detail={describeFiles(files)}
      onDrop={() => downloadFiles(files)} />
  );
}
