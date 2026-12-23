// What typed text is offered as first (launcher.ts).

import { expect, test } from 'vitest';
import { isSentence } from './launcher';

test('sentences are to be asked, commands to be run', () => {
  for (const s of ['put some music on', 'What time is it in Tokyo?', 'weather?', 'open the last report']) expect(isSentence(s), s).toBe(true);
  for (const s of ['firefox', 'htop', 'ls -la', 'cp notes.txt /tmp', 'tar -xf my backup.tar', 'echo $HOME and more', 'cat a b | wc']) expect(isSentence(s), s).toBe(false);
});
