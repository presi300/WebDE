// What Settings loads once and its rows share: the server's settings (a
// draft, saved together with the Save bar) and the kiosk's.

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, atPath, diff, getPath, manager, merge, toasts, type ConfigInfo, type KioskInfo, type KioskSettings, type ServerConfig, type Session } from '@webde/client';

export interface Server {
  info: ConfigInfo;
  draft: ServerConfig;
  /** One setting, by dotted name. */
  set: (key: string, value: unknown) => void;
  /** Back to the system's default. */
  reset: (keys: string[]) => void;
  /** What the draft changes, or undefined. */
  changes: Record<string, unknown> | undefined;
  saving: boolean;
  save: () => Promise<void>;
  discard: () => void;
  /** Every setting back to the system's default, except those a launch
   * option sets (save to keep it). */
  resetAll: () => void;
}

export interface Kiosk {
  info: KioskInfo;
  settings: KioskSettings;
  /** Applied shortly after the last change (sliders send many);
   * `refresh` reads the screens again afterwards. */
  update: (fn: (k: KioskSettings) => void, refresh?: boolean) => void;
  error: string;
}

interface Loaded { session: Session | null; server: Server | null; serverError: string; kiosk: Kiosk | null; kioskError: string }

const Ctx = createContext<Loaded>({ session: null, server: null, serverError: '', kiosk: null, kioskError: '' });

function setAt(o: any, key: string, value: unknown) {
  const path = key.split('.');
  for (const p of path.slice(0, -1)) o = o[p] ??= {};
  o[path[path.length - 1]] = value;
}

export function SettingsState({ session, children }: { session: Session; children: ReactNode }) {
  // (As the page last heard: what's new follows.)
  const [info, setInfo] = useState<ConfigInfo | null>(manager.config);
  const [draft, setDraft] = useState<ServerConfig | null>(() => structuredClone(manager.config?.effective ?? null));
  const [serverError, setServerError] = useState('');
  const [saving, setSaving] = useState(false);
  const saved = useRef(false);
  const loaded = (i: ConfigInfo) => { saved.current = true; manager.config = i; setInfo(i); setDraft(structuredClone(i.effective)); };
  useEffect(() => {
    const before = manager.config;
    api.config().then((i) => {
      // (Saved meanwhile: this may be from before that.)
      if (saved.current) return;
      manager.config = i;
      // (What was changed meanwhile stays changed.)
      setDraft((d) => merge(structuredClone(i.effective), (before && d && diff(d, before.effective)) ?? {}));
      setInfo(i);
    }, (e) => setServerError(String(e?.message || e)));
  }, []);

  const [kioskInfo, setKioskInfo] = useState<KioskInfo | null>(null);
  const [kioskSettings, setKioskSettings] = useState<KioskSettings | null>(null);
  const [kioskError, setKioskError] = useState('');
  const timer = useRef(0);
  const loadKiosk = () => api.kiosk().then((i) => { setKioskInfo(i); setKioskSettings(i.settings); setKioskError(''); }, (e) => setKioskError(String(e?.message || e)));
  useEffect(() => { if (info?.kiosk) loadKiosk(); }, [info?.kiosk]);

  let server: Server | null = null;
  if (info && draft) {
    const changes = diff(draft, info.effective) as Record<string, unknown> | undefined;
    server = {
      info, draft, changes, saving,
      set: (key, value) => setDraft((d) => { const n = structuredClone(d!); setAt(n, key, value); return n; }),
      reset: (keys) => setDraft((d) => keys.reduce((n, k) => merge(n, atPath(k, getPath(info.defaults, k))), d!)),
      save: async () => {
        setSaving(true);
        try {
          loaded(await api.patchConfig(changes ?? {}));
          toasts.show(appliesAtOnce(changes) ? 'Settings saved.' : 'Settings saved. They apply to new sessions.');
          // Streaming defaults apply at once.
          manager.loadDefaults();
          // (Whether there's a chat comes with the sessions.)
          manager.refresh();
        } catch (e: any) {
          toasts.show(`Couldn’t save the settings: ${e.message || e}`, 5000, 'critical');
        }
        setSaving(false);
      },
      discard: () => setDraft(structuredClone(info.effective)),
      resetAll: () => setDraft(Object.entries(info.sources).filter(([, s]) => s === 'flag')
        .reduce((n, [k]) => merge(n, atPath(k, getPath(info.effective, k))), structuredClone(info.defaults))),
    };
  }

  let kiosk: Kiosk | null = null;
  if (kioskInfo && kioskSettings) {
    kiosk = {
      info: kioskInfo, settings: kioskSettings, error: kioskError,
      update: (fn, refresh = false) => setKioskSettings((old) => {
        const next = structuredClone(old!);
        fn(next);
        clearTimeout(timer.current);
        timer.current = window.setTimeout(() => {
          api.saveKiosk(next).then(() => { setKioskError(''); if (refresh) setTimeout(loadKiosk, 800); }, (e) => {
            setKioskError(String(e?.message || e));
            toasts.show('Couldn’t apply the settings to the kiosk.', 5000, 'critical');
          });
        }, 250);
        return next;
      }),
    };
  }

  return <Ctx.Provider value={{ session, server, serverError, kiosk, kioskError }}>{children}</Ctx.Provider>;
}

export const useLoaded = () => useContext(Ctx);

/** The session this Settings window is in. */
export const useSession = (): Session => useContext(Ctx).session!;

/** The server's settings, in a row that is only shown once they're
 * loaded. */
export function useServer(): Server {
  const s = useContext(Ctx).server;
  if (!s) throw new Error('server settings not loaded');
  return s;
}

/** The kiosk's settings, in a row that is only shown once they're loaded. */
export function useKiosk(): Kiosk {
  const k = useContext(Ctx).kiosk;
  if (!k) throw new Error('kiosk settings not loaded');
  return k;
}

/** Whether changes apply once saved, not only to new sessions. */
export const appliesAtOnce = (changes: unknown) => Object.keys(flatten(changes)).every((k) => k === 'networks');

/** Dotted names of what an object of changes holds. */
export function flatten(o: unknown, prefix = ''): Record<string, unknown> {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { [prefix]: o };
  return Object.entries(o).reduce((acc, [k, v]) => ({ ...acc, ...flatten(v, prefix ? `${prefix}.${k}` : k) }), {});
}
