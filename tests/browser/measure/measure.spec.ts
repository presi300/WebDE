// What WebDE costs in everyday situations: the CPU time and wakeups of each of
// its threads, and of the page's. Nothing is checked; the numbers are printed,
// and written to $MEASURE_OUT if it's set (with profiles by `perf`, and traces
// for the browser's Performance tab). How to run it: tests/README.md.

import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { Browser, Page } from '@playwright/test';
import { Desktop } from '../support/desktop.ts';
import { LINKS, over } from '../support/link.ts';
import { test } from '../support/test.ts';
import type { WebDE } from '../support/webde.ts';

const OUT = process.env.MEASURE_OUT;
const GPU = process.env.MEASURE_GPU === '1';
const SECONDS = 15;
if (OUT) mkdirSync(OUT, { recursive: true });

test.use({ env: { WEBDE_GPU: String(GPU), WEBDE_LOG: 'info' } });

interface Thread { name: string; ticks: number; switches: number }

/** The threads of this WebDE's processes, and of what it started. */
function threads(webde: WebDE): Map<string, Thread> {
  const found = new Map<string, Thread>();
  for (const pid of readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
    try {
      if (!readFileSync(`/proc/${pid}/environ`, 'latin1').split('\0').includes(`WEBDE_ADDR=${new URL(webde.url).host}`)) continue;
      const args = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
      const what = args[0].split('/').pop() + (args.includes('--session-id') ? ' (session)' : '');
      for (const tid of readdirSync(`/proc/${pid}/task`)) {
        const at = `/proc/${pid}/task/${tid}`;
        const stat = readFileSync(`${at}/stat`, 'utf8');
        const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
        const switches = [...readFileSync(`${at}/status`, 'utf8').matchAll(/ctxt_switches:\s+(\d+)/g)].reduce((sum, m) => sum + Number(m[1]), 0);
        found.set(tid, { name: `${what}: ${tid === pid ? 'main' : readFileSync(`${at}/comm`, 'utf8').trim()}`, ticks: Number(fields[11]) + Number(fields[12]), switches });
      }
    } catch { /* ended, or another user's */ }
  }
  return found;
}

/** Measure for SECONDS while `during` goes on. */
async function measure(name: string, browser: Browser, page: Page, webde: WebDE, during: () => Promise<unknown> = async () => {}) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  const [before, was, start] = [threads(webde), await metrics(), Date.now()];
  const perf = OUT && spawn('perf', ['record', '-q', '-e', 'cpu-clock:u', '--user-callchains', '--no-bpf-event', '-F', '499', '--call-graph', 'dwarf,16384', '-o', `${OUT}/${name}.perf`, '-p',
    [...new Set([...readdirSync('/proc').filter((pid) => /^\d+$/.test(pid) && isOurs(pid, webde))])].join(','), '--', 'sleep', String(SECONDS)], { stdio: 'ignore' });
  let over = false;
  const busy = (async () => { while (!over) { await during(); await page.waitForTimeout(0); } })();
  await new Promise((done) => setTimeout(done, SECONDS * 1000));
  over = true;
  await busy;
  const [after, is, seconds] = [threads(webde), await metrics(), (Date.now() - start) / 1000];
  if (perf) await new Promise((done) => (perf.exitCode === null ? perf.once('exit', done) : done(null)));
  const rows = [...after].map(([tid, t]) => {
    const b = before.get(tid) ?? { ticks: 0, switches: 0 };
    return { name: t.name, cpu: (t.ticks - b.ticks) / seconds, wakes: (t.switches - b.switches) / seconds };
  }).filter((r) => r.cpu >= 0.1 || r.wakes >= 1).sort((a, b) => b.cpu - a.cpu || b.wakes - a.wakes);
  const rate = (m: string) => (is[m] - was[m]) / seconds;
  const text = [`== ${name}${GPU ? ' (GPU)' : ''}, ${seconds.toFixed(0)} s`,
    ...rows.map((r) => `  ${r.cpu.toFixed(1).padStart(6)} % CPU ${r.wakes.toFixed(0).padStart(6)} switches/s  ${r.name}`),
    `  page: ${(rate('TaskDuration') * 100).toFixed(1)} % busy (scripts ${(rate('ScriptDuration') * 100).toFixed(1)}, layout ${(rate('LayoutDuration') * 100).toFixed(1)}, styles ${(rate('RecalcStyleDuration') * 100).toFixed(1)}), ${rate('LayoutCount').toFixed(1)} layouts/s, ${rate('RecalcStyleCount').toFixed(1)} style passes/s, heap ${(is.JSHeapUsedSize / 1e6).toFixed(0)} MB, ${is.Nodes} nodes`,
    ''].join('\n');
  console.log(text);
  if (OUT) writeFileSync(`${OUT}/${name}.txt`, text);
  if (OUT) {
    await browser.startTracing(page, { path: `${OUT}/${name}.trace.json`, categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-v8.cpu_profiler', 'v8.execute', 'blink.user_timing'] });
    const until = Date.now() + 5000;
    while (Date.now() < until) { await during(); await page.waitForTimeout(10); }
    await browser.stopTracing();
  }
}

function isOurs(pid: string, webde: WebDE) {
  try {
    return readFileSync(`/proc/${pid}/environ`, 'latin1').split('\0').includes(`WEBDE_ADDR=${new URL(webde.url).host}`) && readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0')[0].endsWith('webde');
  } catch { return false; }
}

test('idle', async ({ browser, desktop }) => {
  for (let i = 0; i < 3; i++) await desktop.openTerminal();
  await desktop.page.mouse.move(5, 500);
  await desktop.page.waitForTimeout(10_000);
  await measure('idle', browser, desktop.page, desktop.webde);
});

// (Its progress bar moves all the time.)
test('something small moving', async ({ browser, desktop }) => {
  await desktop.newWindow(() => desktop.spawn('gtk3-widget-factory'));
  await desktop.page.waitForTimeout(5000);
  await measure('small', browser, desktop.page, desktop.webde);
  console.log(JSON.stringify(await desktop.page.evaluate(() => webde.manager.active!.stats)));
});

test('typing', async ({ browser, desktop }) => {
  await desktop.openTerminal();
  await desktop.page.waitForTimeout(3000);
  await measure('typing', browser, desktop.page, desktop.webde, () => desktop.page.keyboard.type('echo hello ', { delay: 60 }));
});

test('scrolling', async ({ browser, desktop }) => {
  await desktop.openScrolling({ columns: 100, options: '--maximized' });
  await desktop.page.waitForTimeout(3000);
  await measure('scrolling', browser, desktop.page, desktop.webde);
});

test('video', async ({ browser, desktop }) => {
  await desktop.spawn('gst-launch-1.0 videotestsrc pattern=zone-plate kx2=20 ky2=20 kt=1 is-live=true ! video/x-raw,width=1920,height=1080,framerate=60/1 ! waylandsink fullscreen=true');
  await desktop.page.waitForTimeout(6000);
  await measure('video', browser, desktop.page, desktop.webde);
  console.log(JSON.stringify(await desktop.page.evaluate(() => webde.manager.active!.stats)));
});

test('moving a window', async ({ browser, desktop }) => {
  await desktop.openTerminal();
  const window = await desktop.openTerminal();
  const title = (await window.frame.boundingBox())!;
  const { mouse } = desktop.page;
  await mouse.move(title.x + 150, title.y + 12);
  await mouse.down();
  let t = 0;
  await measure('moving', browser, desktop.page, desktop.webde, async () => { t += 0.1; await mouse.move(title.x + 150 + 200 * Math.sin(t), title.y + 80 + 60 * Math.cos(t)); await desktop.page.waitForTimeout(8); });
  await mouse.up();
});

test.describe('opening', () => {
  test.use({ expectedErrors: [/ERR_CONNECTION_REFUSED/] }); // (the link's end)

  test('the page', async ({ page, webde }) => {
  for (const [name, link] of [['mobile', LINKS.mobile], ['wifi', LINKS.wifi]] as const) {
    const way = await over(link, webde.loginLink());
    const started = Date.now();
    await page.goto(way.url);
    const desktop = new Desktop(page, webde);
    await desktop.newSession();
    const first = Date.now() - started;
    // (The page notes the moment itself: Playwright looks only now and then.)
    await page.addInitScript(() => {
      const look = new MutationObserver(() => {
        if (!document.querySelector('.quick-btn .k-dot-ok')) return;
        look.disconnect();
        performance.mark('connected');
      });
      look.observe(document, { subtree: true, childList: true, attributes: true });
    });
    const reloads: number[] = [];
    for (let i = 0; i < 9; i++) {
      await page.reload();
      await desktop.waitConnected();
      reloads.push(Math.round(await page.evaluate(() => performance.getEntriesByName('connected')[0].startTime)));
    }
    reloads.sort((a, b) => a - b);
    const sizes = await page.evaluate(() => performance.getEntriesByType('resource').map((r) => r as PerformanceResourceTiming).map((r) => [Math.round(r.startTime), Math.round(r.duration), Math.round(r.transferSize / 1000), new URL(r.name).pathname]));
    console.log(`== opening over ${name}: login to desktop ${first} ms, reload ${reloads[4]} ms (${reloads.join(' ')})\n${sizes.map((s) => `  ${s.join('\t')}`).join('\n')}`);
    way.stop();
  }
  });
});

// (Memory that grows with each round is lost.)
test('memory as windows open and close', async ({ desktop, webde: w }) => {
  const pid = readdirSync('/proc').find((pid) => /^\d+$/.test(pid) && isOurs(pid, w) && readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('--session-id'))!;
  const rss = () => Object.fromEntries([...readFileSync(`/proc/${pid}/status`, 'utf8').matchAll(/(VmRSS|RssAnon|Threads):\s+(\d+)/g)].map((m) => [m[1], m[1] === 'Threads' ? +m[2] : Math.round(+m[2] / 1000)]));
  const fds = () => readdirSync(`/proc/${pid}/fd`).length;
  console.log('start', JSON.stringify(rss()), fds());
  for (let round = 0; round < 7; round++) {
    for (let i = 0; i < 12; i++) await desktop.spawn("foot sh -c 'seq 2000; sleep 1.5'");
    await desktop.page.waitForTimeout(6000);
    console.log(`after ${(round + 1) * 12}`, JSON.stringify(rss()), 'fds', fds(), 'heap MB', await desktop.page.evaluate(() => Math.round((performance as any).memory.usedJSHeapSize / 1e6)));
  }
});
