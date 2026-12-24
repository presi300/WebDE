// A WebDE of the test's own, on a spare port with temporary folders. It can't
// touch one you're running: its address, settings, logs and sockets are its
// own, and only processes with its address in their environment are stopped.

import { request } from '@playwright/test';
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '../../..');
export const PASSWORD = 'browser test pass 1';

const BINARY = process.env.WEBDE_BINARY ?? `${ROOT}/target/release/webde`;

// An app with an action of its own, in its desktop file.
const testApp = (folder: string) => `[Desktop Entry]
Type=Application
Name=Test actions
Exec=true
Actions=note;

[Desktop Action note]
Name=Write a note
Exec=touch ${folder}/action-ran
`;

export class WebDE {
  readonly url: string;
  private server: ChildProcess | null = null;
  private readonly env: Record<string, string>;

  private constructor(readonly folder: string, private readonly address: string, extra: Record<string, string>) {
    this.url = `https://${address}`;
    const outside = Object.entries(process.env).filter(([name]) => !name.startsWith('WEBDE_') && name !== 'XDG_SESSION_ID');
    this.env = {
      ...Object.fromEntries(outside) as Record<string, string>,
      WEBDE_LISTEN: address,
      WEBDE_ADDR: address,
      WEBDE_RUNTIME_DIR: `${folder}/run`,
      WEBDE_KIOSK_DIR: `${folder}/run`,
      WEBDE_CONFIG: `${folder}/config/config.toml`,
      WEBDE_DEFAULTS: `${folder}/config/defaults.toml`,
      WEBDE_LOG_DIR: `${folder}/logs`,
      // (WebDE keeps shaders there: not in the user's.)
      XDG_DATA_HOME: `${folder}/share`,
      // (It writes GTK's colours there.)
      XDG_CONFIG_HOME: `${folder}/xdg-config`,
      WEBDE__SESSION__SCREENSHOT_DIR: `${folder}/screenshots`,
      WEBDE_DROP_DIR: `${folder}/dropped`,
      WEBDE_LOG: 'debug',
      WEBDE_TLS: 'true',
      WEBDE_GPU: 'false',
      // Never the machine's real Tailscale.
      WEBDE_TAILSCALE: 'false',
      // Nor its network's connections.
      WEBDE_NETWORK_MANAGER: 'false',
      // No camera in the user's PipeWire (camera.spec.ts has its own).
      WEBDE_CAMERA: 'false',
      XDG_DATA_DIRS: `${folder}/data:${process.env.XDG_DATA_DIRS ?? '/usr/local/share:/usr/share'}`,
      ...extra,
    };
  }

  /** Start one. `env` adds to its environment, which can set any option. The
   * welcome tour, which would be in the way, only opens with `tour`. */
  static async start(env: Record<string, string> = {}, { tour = false } = {}): Promise<WebDE> {
    // (A short path, as those of Unix sockets can't be long, without capitals,
    // as tests type it: Playwright presses no Shift for them.)
    const folder = `/tmp/webde-test-${randomBytes(4).toString('hex')}`;
    mkdirSync(folder, { mode: 0o700 });
    const webde = new WebDE(folder, `127.0.0.1:${await freePort()}`, env);
    mkdirSync(`${folder}/config`);
    writeFileSync(`${folder}/config/defaults.toml`, `[shell.theme]\nmode = "light"\n${tour ? '' : '[shell.tour]\ndesktop = true\nphone = true\n'}`);
    mkdirSync(`${folder}/data/applications`, { recursive: true });
    writeFileSync(`${folder}/data/applications/webde-test-actions.desktop`, testApp(folder));
    try {
      await webde.startServer();
    } catch (error) {
      await webde.stop();
      throw error;
    }
    return webde;
  }

  /** Start the server, and wait until it answers: at first, or again after
   * `stopServer`. */
  async startServer() {
    const out = openSync(`${this.folder}/server.out`, 'a');
    this.server = spawn(BINARY, [], { env: this.env, stdio: ['ignore', out, out], detached: true });
    this.server.unref();
    closeSync(out);
    await this.waitUntilItAnswers();
  }

  /** Stop only the server: its sessions go on. */
  async stopServer() {
    const server = this.server!;
    const ended = new Promise((done) => server.once('exit', done));
    server.kill();
    await ended;
  }

  /** Stop the server, its sessions and their apps (sessions outlive it).
   * They're asked first: a session that's killed leaves its virtual speaker
   * in the user's sound settings. */
  async stop() {
    for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
      for (const pid of this.processes()) {
        try { process.kill(pid, signal); } catch { /* it ended by itself */ }
      }
      for (let i = 0; i < 100 && this.processes().length; i++) await later(50);
      if (!this.processes().length) return;
    }
  }

  remove() {
    rmSync(this.folder, { recursive: true, force: true });
  }

  /** A link that logs a browser in. */
  loginLink(): string {
    return execFileSync(BINARY, ['--login-link'], { env: this.env, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().replace('http:', 'https:');
  }

  /** A pairing code for another device, as `webde --login-link --device`
   * says it. */
  pairingCode(): string {
    const made = spawnSync(BINARY, ['--login-link', '--device', 'Typed'], { env: this.env, encoding: 'utf8' });
    const code = /[2-9A-Z]{4}-[2-9A-Z]{4}-[2-9A-Z]{4}/.exec(made.stderr)?.[0];
    if (!code) throw new Error(`no code from webde --login-link: ${made.stderr}`);
    return code;
  }

  /** Set the first password, or change it from another browser (which locks
   * this test's). */
  async setPassword(password: string, current?: string) {
    const other = await request.newContext({ ignoreHTTPSErrors: true });
    try {
      await other.get(this.loginLink());
      const body = { new: password, current };
      if (current) await this.post(other, '/api/unlock', { password: current });
      await this.post(other, '/api/password', body);
    } finally {
      await other.dispose();
    }
  }

  private async post(browser: Awaited<ReturnType<typeof request.newContext>>, api: string, data: object) {
    const reply = await browser.post(this.url + api, { data, headers: { 'X-WebDE': '1', Origin: this.url } });
    if (!reply.ok()) throw new Error(`${api}: ${reply.status()} ${await reply.text()}`);
  }

  /** The contents of one of its files, or null: `config/shell.json`. */
  read(file: string): string | null {
    const at = `${this.folder}/${file}`;
    return existsSync(at) ? readFileSync(at, 'utf8') : null;
  }

  /** The names of the files in one of its folders. */
  files(folder: string): string[] {
    const at = `${this.folder}/${folder}`;
    return existsSync(at) ? readdirSync(at) : [];
  }

  /** What's wrong in its logs: parts of it that crashed. */
  panics(): string[] {
    const logs = existsSync(`${this.folder}/logs`) ? readdirSync(`${this.folder}/logs`).filter((name) => name.endsWith('.log')) : [];
    return ['server.out', ...logs.map((name) => `logs/${name}`)]
      .flatMap((file) => (this.read(file) ?? '').split('\n').filter((line) => /panicked|panic in thread/.test(line)));
  }

  private processes(): number[] {
    const mark = `WEBDE_ADDR=${this.address}`;
    return readdirSync('/proc').filter((name) => /^\d+$/.test(name)).map(Number).filter((pid) => {
      try {
        return pid !== process.pid && readFileSync(`/proc/${pid}/environ`, 'latin1').split('\0').includes(mark);
      } catch {
        return false; // ended, or another user's
      }
    });
  }

  private async waitUntilItAnswers() {
    const [host, port] = this.address.split(':');
    const answers = () => new Promise<boolean>((done) => {
      const socket = net.connect(Number(port), host);
      socket.on('connect', () => { socket.destroy(); done(true); });
      socket.on('error', () => done(false));
    });
    for (let i = 0; i < 300; i++) {
      if (await answers()) return;
      await later(50);
    }
    throw new Error(`WebDE didn't start: ${this.read('server.out')}`);
  }
}

const later = (ms: number) => new Promise((done) => setTimeout(done, ms));

function freePort(): Promise<number> {
  return new Promise((done) => {
    const server = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => done(port));
    });
  });
}
