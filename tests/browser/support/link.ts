// A slow or uneven connection, for tests: a proxy on a port of its own that
// carries a WebDE's traffic at a link's speed, as late as it would arrive.

import net from 'node:net';

export interface Link {
  mbit: number;
  /** One way, in ms. */
  delay: number;
  /** Up to this much later, in ms, now and then. */
  jitter: number;
  /** After a quiet moment the radio naps: up to this long, in ms. */
  nap: number;
}

export const LINKS = {
  wifi: { mbit: 150, delay: 1.5, jitter: 6, nap: 100 },
  vpn: { mbit: 40, delay: 20, jitter: 3, nap: 0 },
  far: { mbit: 10, delay: 50, jitter: 3, nap: 0 },
  mobile: { mbit: 8, delay: 40, jitter: 25, nap: 0 },
} satisfies Record<string, Link>;

/** A radio naps after this long without traffic (ms). */
const QUIET = 50;

/** One direction of a link, shared by all its connections. */
class Direction {
  private free = 0; // when all before has been sent
  private last = 0; // when the last of it arrives
  private awake = 0;
  private readonly queue: { at: number; arrive: () => void }[] = [];
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly link: Link) {}

  carry(data: Buffer, from: net.Socket, to: net.Socket, held: { bytes: number }) {
    const now = performance.now(), { mbit, delay, jitter, nap } = this.link;
    if (nap && now - this.last > QUIET) this.awake = now + Math.random() * nap;
    this.free = Math.max(this.free, now, this.awake) + data.length * 8 / mbit / 1000;
    held.bytes += data.length;
    // What's on its way, as TCP allows; more waits at the sender.
    if (held.bytes > Math.max(256e3, mbit * 125 * delay * 4)) from.pause();
    this.at(this.free + delay + Math.random() ** 3 * jitter, () => {
      if (!to.destroyed) to.write(data);
      held.bytes -= data.length;
      from.resume();
    });
  }

  /** The connection ends, after what's still on its way. */
  end(to: net.Socket) { this.at(this.last, () => to.end()); }

  // In order, always: timers alone can swap two that are close.
  private at(time: number, arrive: () => void) {
    this.last = Math.max(this.last, time);
    this.queue.push({ at: this.last, arrive });
    this.deliver();
  }

  private deliver() {
    while (this.queue.length && this.queue[0].at <= performance.now() + 0.3) this.queue.shift()!.arrive();
    if (!this.queue.length || this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; this.deliver(); }, Math.max(1, this.queue[0].at - performance.now()));
  }
}

/** Reach `url` over `link`: the address to use instead. `cut(true)` makes
 * it carry nothing, as a network that's gone does (connections stay open,
 * and new ones are taken), until `cut(false)`; what was lost meanwhile
 * stays lost. `used`: the connections made so far, and the bytes that came
 * to the page. */
export async function over(link: Link, url: string): Promise<{ url: string; stop: () => void; cut: (on: boolean) => void; used: { connections: number; bytes: number } }> {
  const { port } = new URL(url), up = new Direction(link), down = new Direction(link);
  const open = new Set<net.Socket>();
  const used = { connections: 0, bytes: 0 };
  let cut = false;
  const proxy = net.createServer({ noDelay: true }, (page) => {
    used.connections++;
    const host = net.connect({ port: Number(port), host: '127.0.0.1', noDelay: true });
    for (const [from, to, way] of [[page, host, up], [host, page, down]] as const) {
      const held = { bytes: 0 };
      open.add(from);
      from.on('data', (data: Buffer) => {
        if (cut) return;
        if (way === down) used.bytes += data.length;
        way.carry(data, from, to, held);
      });
      from.on('error', () => {});
      from.on('close', () => { open.delete(from); way.end(to); });
    }
  });
  await new Promise<void>((done) => { proxy.listen(0, '127.0.0.1', done); });
  const there = (proxy.address() as net.AddressInfo).port;
  return {
    url: url.replace(`:${port}`, `:${there}`),
    stop: () => { proxy.close(); for (const socket of open) socket.destroy(); },
    cut: (on) => { cut = on; },
    used,
  };
}
