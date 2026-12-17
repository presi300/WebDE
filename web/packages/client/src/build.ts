// Which build of WebDE something runs, from its build ID: `VERSION-COMMIT-TIME`,
// the commit with `+changes` if it was built with uncommitted changes, the
// time in hex seconds since 1970 (build.rs).

export interface Build {
  version: string;
  /** Short commit hash, or `unknown`. */
  commit: string;
  /** Built with uncommitted changes. */
  changes: boolean;
  built: Date;
}

/** Null for an ID of another shape (from a WebDE before commits were in it). */
export function parseBuild(id: string): Build | null {
  const m = /^([^-]+)-([0-9a-z]+)(\+changes)?-([0-9a-f]+)$/.exec(id);
  if (!m) return null;
  return { version: m[1], commit: m[2], changes: !!m[3], built: new Date(parseInt(m[4], 16) * 1000) };
}

/** `e5afe79 with uncommitted changes, built 17 Dec, 13:05` (local time). */
export function describeBuild(id: string): string {
  const b = parseBuild(id);
  if (!b) return id;
  const when = `${b.built.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${b.built.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  return `${b.commit}${b.changes ? ' with uncommitted changes' : ''}, built ${when}`;
}
