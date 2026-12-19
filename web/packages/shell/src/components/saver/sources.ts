// The code of the user's own shaders, as it came from the server.

import { api, Emitter } from '@webde/client';
import { ownFile } from '../../shell/wallpapers';

export interface Source {
  code: string;
  /** The moment it stands still at, in seconds; undefined: wherever it stops. */
  rest?: number;
}

/** Kept in the file itself, as its last line, so it goes where the file goes. */
const REST = /\n*\/\/ WebDE: stands still at (\d+(?:\.\d+)?) s\s*$/;

export function parseSource(text: string): Source {
  const rest = REST.exec(text);
  return rest ? { code: text.slice(0, rest.index), rest: Number(rest[1]) } : { code: text };
}

export const sourceText = ({ code, rest }: Source) =>
  (rest === undefined ? code : `${code.trimEnd()}\n\n// WebDE: stands still at ${rest.toFixed(1)} s\n`);

/** Short, for telling one version of a shader from another (FNV-1a). */
function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return `${(h >>> 0).toString(36)}-${text.length.toString(36)}`;
}

class Sources extends Emitter {
  private all = new Map<string, Source & { key: string }>();
  private loading = new Map<string, Promise<void>>();

  has(id: string) { return this.all.has(id); }
  get(id: string): Source | undefined { return this.all.get(id); }
  /** What its speed is kept under: the same code is as fast by any name. */
  key(id: string): string { return this.all.get(id)?.key ?? id; }

  put(id: string, s: Source) {
    this.all.set(id, { ...s, key: hash(s.code) });
    this.changed();
  }

  /** Once; a change made elsewhere shows when the page loads again. */
  load(id: string): Promise<void> {
    if (this.all.has(id) || !ownFile(id)) return Promise.resolve();
    let run = this.loading.get(id);
    if (!run) {
      run = api.shader(ownFile(id)!).then((text) => this.put(id, parseSource(text))).finally(() => this.loading.delete(id));
      this.loading.set(id, run);
    }
    return run;
  }
}

export const sources = new Sources();
