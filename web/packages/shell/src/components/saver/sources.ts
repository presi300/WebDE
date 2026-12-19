// The code of the user's own shaders, as it came from the server.

import { api, Emitter } from '@webde/client';
import { ownFile } from '../../shell/wallpapers';
import { plan, type Parts, type Plan } from './files';

/** One a shader draws with: as it's kept, and as it's drawn. */
export interface Picture { blob: Blob; image: ImageBitmap }

/** Rejects when it isn't one. (As shaders want it: the colours as they are,
 * the first row at the bottom.) */
export const readPicture = async (blob: Blob): Promise<Picture> =>
  ({ blob, image: await createImageBitmap(blob, { imageOrientation: 'flipY', premultiplyAlpha: 'none', colorSpaceConversion: 'none' }) });

export interface Source {
  code: string;
  /** The other files it's made of, if any. */
  parts?: Parts;
  /** Those it draws with, by where they are. */
  pictures?: Record<string, Picture>;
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
  private all = new Map<string, Source & { key: string; plan: Plan }>();
  private loading = new Map<string, Promise<void>>();

  has(id: string) { return this.all.has(id); }
  get(id: string): Source | undefined { return this.all.get(id); }
  /** All it takes to draw it. */
  plan(id: string): Plan | undefined { return this.all.get(id)?.plan; }
  /** Whether it can only be drawn from the start on (`Painter.runUp`). */
  grows(id: string): boolean { return !!this.plan(id)?.grows; }
  /** What its speed is kept under: the same code is as fast by any name. */
  key(id: string): string { return this.all.get(id)?.key ?? id; }

  put(id: string, s: Source) {
    const pictures = Object.entries(s.pictures ?? {}), made = plan(ownFile(id)!, s.code, s.parts, new Set(pictures.map(([file]) => file)));
    const all = made.passes.map((p) => p.whole.code + p.whole.channels.map((c, n) => `\n${n} ${c.file} ${c.nearest} ${c.wrap}`).join('')).join('\n');
    this.all.set(id, { ...s, plan: made, key: hash(all + pictures.map(([file, p]) => `\n${file} ${p.blob.size}`).join('')) });
    this.changed();
  }

  /** Once, unless `again`; a change made elsewhere shows when the page loads
   * again. */
  load(id: string, again = false): Promise<void> {
    if ((this.all.has(id) && !again) || !ownFile(id)) return Promise.resolve();
    let run = this.loading.get(id);
    if (!run) {
      run = api.shader(ownFile(id)!).then(async ({ code, parts, pictures }) => {
        const read = await Promise.all(pictures.map(async (file) => [file, await readPicture(await api.shaderPicture(file))] as const));
        this.put(id, { ...parseSource(code), parts, pictures: Object.fromEntries(read) });
      }).finally(() => this.loading.delete(id));
      this.loading.set(id, run);
    }
    return run;
  }
}

export const sources = new Sources();
