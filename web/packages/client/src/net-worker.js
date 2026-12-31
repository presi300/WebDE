// Network worker: owns the WebSocket to a session and draws window frames
// straight into the windows' OffscreenCanvases, so frames never touch the
// page's main thread.
//
// Frames (binary kind 7) are decoded with the browser's native decoders:
// PNG, WebP and JPEG through createImageBitmap, H.264 through WebCodecs.
// Each frame is acknowledged once it's drawn; the host uses the
// acknowledgements for flow control and to estimate bandwidth.
//
// Page → worker: {t:'connect', url} {t:'close'} {t:'send', data}
//   {t:'canvas', id, canvas} {t:'drop', id} {t:'drain', n}
//   {t:'fills', id, w, h}: a full-screen window covers that many of the screen's
//   pixels (0 × 0: it's no longer full screen)
//   {t:'sharp', on}: whether games are enlarged sharply (Settings)
// Worker → page: {t:'open'} {t:'close'} {t:'text', data} {t:'bin', data}
//   {t:'size', id, w, h} {t:'stats', frames, bytes, video, hevc, shown, quiet} {t:'hevc_failed'} {t:'drained', n}
//   (quiet: ms since the session last sent anything, while connected)

import { AVC, HEV, decodes } from './codecs';
import { createEnlarger } from './enlarge.js';
import { watchStarts } from './starts';

const HEADER = 37;
const MIME = { 1: 'image/png', 2: 'image/webp', 3: 'image/jpeg' };
const H264 = 4, HEVC = 5;
const isVideo = (codec) => codec === H264 || codec === HEVC;
// Video frames a window may have here that aren't drawn yet.
const MOST_WAITING = 3;
// A frame beyond those is acknowledged once drawn, or after this long (ms):
// some decoders want more frames before they give the first one out.
const LONGEST_WAIT = 250;
const KEY = 1, MORE = 2, SHAPE = 4; // a frame region's flags
const CONFIG = { [H264]: AVC, [HEVC]: HEV };

let ws = null;
// When the session last sent anything (performance.now()). It sends its
// link statistics every second while connected, shown or not.
let heard = 0;
// Nothing from the session for this long (ms): the network has gone
// (a train's tunnel, Wi-Fi out of reach) without the socket noticing, as
// TCP can take minutes to. Dropped and opened again.
const SILENT_DROP = 10_000;
// A connection that hasn't opened after this long (ms) is given up and
// tried again: over a network that's gone, opening one hangs for minutes.
const CONNECT_TIMEOUT = 10_000;
const wins = new Map();
// Windows whose picture came before their canvas, so it's lost. (The page
// makes the canvas when it hears of the window; the first frame may be
// milliseconds behind that, and an app that draws once sends no other.)
const missed = new Set();
const stats = { frames: 0, bytes: 0, video: 0, hevc: 0 };

// What this browser decodes, sent to the host when connected.
const caps = (async () => {
  const [h264, hevc] = await Promise.all([decodes(AVC), decodes(HEV)]);
  let webp = false;
  try {
    // 1×1 lossless WebP.
    const b64 = 'UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==';
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    (await createImageBitmap(new Blob([bytes], { type: 'image/webp' }))).close();
    webp = true;
  } catch { /* not supported */ }
  return { h264, hevc, webp, shape: true, parts: true };
})();

// Some browsers say they decode HEVC, then can't (Chromium on Linux, with
// VAAPI forced on: most decoders fail). After this many HEVC decoders
// failed, the host is told this one doesn't, and sends H.264.
const HEVC_FAILURES = 3;
let hevcFailures = 0;

async function sendCaps() {
  send(JSON.stringify({ t: 'caps', ...(await caps), ...(hevcFailures >= HEVC_FAILURES ? { hevc: false } : {}) }));
}

function hevcFailed() {
  if (++hevcFailures !== HEVC_FAILURES) return;
  console.warn('HEVC video keeps failing to decode: asking for H.264');
  sendCaps();
  post({ t: 'hevc_failed' });
}

// Frames that failed: told to the page, which logs them (a few only).
let failures = 0;
function frameFailed(id, e) {
  console.error(`window ${id}: frame failed`, e);
  if (failures++ < 20) post({ t: 'error', msg: `window ${id}: frame failed: ${(e && e.message) || e}`, stack: (e && e.stack) || '' });
}

function post(m, transfer) {
  self.postMessage(m, transfer || []);
}

/** Pictures of this device's camera or screen waiting to be sent, in bytes:
 * over this the page skips some (session/pictures.ts) until it's down to
 * half, or they'd come ever later. */
const PICTURE_BACKLOG = 200_000;
/** How often that's looked at meanwhile, in ms (a socket doesn't say). */
const PICTURE_LOOK = 20;
let picturesBusy = 0;

/** A picture of this device's camera or screen. */
function sendPicture(data) {
  // (The page hears of a lost connection, and begins again with a key one.)
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(data);
  if (picturesBusy || ws.bufferedAmount <= PICTURE_BACKLOG) return;
  post({ t: 'pictures_busy', on: true });
  picturesBusy = setInterval(() => {
    if (ws && ws.readyState === WebSocket.OPEN && ws.bufferedAmount > PICTURE_BACKLOG / 2) return;
    clearInterval(picturesBusy);
    picturesBusy = 0;
    post({ t: 'pictures_busy', on: false });
  }, PICTURE_LOOK);
}

function send(data) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(data);
}

function connect(url) {
  if (ws) { ws.onclose = null; ws.close(); }
  const sock = ws = new WebSocket(url);
  ws.binaryType = 'arraybuffer';
  missed.clear();
  setTimeout(() => { if (ws === sock && sock.readyState === WebSocket.CONNECTING) drop(); }, CONNECT_TIMEOUT);
  ws.onopen = async () => {
    heard = performance.now();
    await sendCaps();
    post({ t: 'open' });
  };
  ws.onclose = closed;
  ws.onmessage = (ev) => {
    heard = performance.now();
    if (typeof ev.data === 'string') {
      // The host measures the connection's latency.
      if (ev.data.length < 40 && ev.data.includes('"t":"ping"')) {
        send(JSON.stringify({ t: 'pong', n: JSON.parse(ev.data).n }));
        return;
      }
      // A window's new geometry (size, shadow offsets) goes with the frame
      // that follows it: applied on its own, the old picture showed
      // stretched to the new size until the new one was decoded (flicker
      // while resizing).
      if (ev.data.includes('"t":"geometry"')) {
        const id = JSON.parse(ev.data).id;
        const w = wins.get(id);
        if (w) { holdGeometry(w, ev.data); return; }
      }
      // Which parts of the video frames from the next one on to draw.
      if (ev.data.includes('"t":"video_parts"')) {
        const m = JSON.parse(ev.data), w = wins.get(m.id);
        if (w) w.moves = m.parts;
        return;
      }
      post({ t: 'text', data: ev.data });
      return;
    }
    const kind = new Uint8Array(ev.data, 0, 1)[0];
    if (kind === 7) onFrame(ev.data);
    else post({ t: 'bin', data: ev.data }, [ev.data]);
  };
}

function holdGeometry(w, data) {
  w.geometry = data;
  clearTimeout(w.geoTimer);
  // No frame after all (nothing changed but the geometry): apply it anyway.
  w.geoTimer = setTimeout(() => releaseGeometry(w), 500);
}

/** Geometry held with no frame after it: apply it as it is. */
function releaseGeometry(w) {
  clearTimeout(w.geoTimer);
  if (w.geometry) post({ t: 'meta', id: w.id, geometry: w.geometry });
  w.geometry = null;
}

/** A frame is on the canvas: tell the page its size and the geometry that
 * came with it, in one message (applied together, so the picture is never
 * shown at a size it doesn't have). */
function drawn(w, geometry) {
  enlarge(w);
  if (!geometry && !w.resized) return;
  post({ t: 'meta', id: w.id, size: w.resized, geometry });
  w.resized = null;
}

function newWin(canvas) {
  return {
    // Its picture, as it came. The page's canvas, or while that shows it
    // enlarged (`enlarge`), one of ours.
    canvas,
    ctx: canvas.getContext('2d'),
    big: null, // the page's canvas, meanwhile
    fills: null, // full screen: how many of the screen's pixels it covers, { w, h }
    moving: 0, // video pictures since the last still one, while full screen
    chain: Promise.resolve(),
    dec: null,
    needKey: true,
    lastKeyReq: 0,
    undrawn: 0, // video frames that came and aren't drawn yet
    pending: [], // resolvers of frames given to the decoder, in order
    sizes: new Map(), // seq -> buffer size, geometry and `moves`, for video frames still decoding
    geometry: null, // held until its frame is drawn
    geoTimer: 0,
    shape: null, // what's see-through in its video: { seq, bw, bh, areas: [{ x, y, picture }] }
    shapes: [], // the same, for video frames still decoding
    parts: [], // still regions of the frame being received
    moves: null, // the parts of a video frame to draw, [x, y, w, h] each; null: all
    decStart: new Map(), // timestamp (seq) -> when it went to the decoder
    queue: [], // decoded video pictures, each for a refresh of the screen to come
    draws: 0, // video pictures drawn since the screen's last refresh
    came: 0, // and that came out of the decoder since then
    uneven: 0, // how often two came for one refresh, lately
    lastIn: 0, // when the last of them had come
  };
}

function resetWin(id) {
  const w = wins.get(id);
  if (!w) return;
  if (w.dec && w.dec.state !== 'closed') w.dec.close();
  w.dec = null;
  w.needKey = true;
  w.sizes.clear();
  w.parts = [];
  w.moves = null;
  w.shapes = [];
  w.shape = null;
  for (const picture of w.queue.splice(0)) picture.frame.close();
  releaseGeometry(w);
  for (const r of w.pending.splice(0)) r();
}

// `arrived`: when the frame came in. The host leaves the time we held it
// (decoding, drawing) out of its network estimate.
function ack(id, seq, arrived) {
  const held = arrived === undefined ? 0 : Math.max(0, performance.now() - arrived);
  send(JSON.stringify({ t: 'ack', id, seq, held: Math.round(held * 10) / 10 }));
}

function requestKey(id, w) {
  const now = performance.now();
  if (now - w.lastKeyReq < 500) return;
  w.lastKeyReq = now;
  send(JSON.stringify({ t: 'keyframe', id }));
}

// The browser may take a canvas's picture away (the graphics driver started
// over, the computer slept) and give it back blank. The host doesn't know:
// it would only send what changes next, on an otherwise missing window. So
// ask for all of it, once the canvases lost together are all back (some
// take a moment longer; a picture drawn before is lost with them).
const BACK_TOGETHER = 150;
function repaintWhenRestored(w, canvas) {
  canvas.addEventListener('contextrestored', () => {
    clearTimeout(w.repaintTimer);
    w.repaintTimer = setTimeout(() => {
      if (wins.get(w.id) === w) send(JSON.stringify({ t: 'keyframe', id: w.id }));
    }, BACK_TOGETHER);
  });
}

function videoDecoder(id, w, codec) {
  const dec = new VideoDecoder({
    output: (frame) => {
      const t0 = w.decStart.get(frame.timestamp);
      if (t0 !== undefined) {
        w.decStart.delete(frame.timestamp);
        noteDecode(performance.now() - t0);
      }
      const meta = w.sizes.get(frame.timestamp);
      w.sizes.delete(frame.timestamp);
      pace(w, { frame, meta, arrived: t0 ?? performance.now() });
    },
    error: (e) => {
      console.warn(`window ${id}: video decoder error`, e);
      if (w.decCodec === HEVC) hevcFailed();
      if (w.dec === dec) w.dec = null;
      w.needKey = true;
      drawQueued(w);
      for (const r of w.pending.splice(0)) r();
      requestKey(id, w);
    },
  });
  dec.configure(CONFIG[codec]);
  w.decCodec = codec;
  return dec;
}

// A connection (Wi-Fi above all) delivers an even 60 pictures a second in
// bunches. Drawn as they come, one replaces another before the screen shows
// it, and the last stays for two refreshes: a stutter. So the screen gets one
// picture each time it refreshes: what comes early waits for the next. That's
// later by up to a refresh or two, so only while they come unevenly: on a good
// connection pictures are drawn as they come.
/** Pictures that may wait. More than these and they're late, not uneven. */
const MOST_QUEUED = 2;
/** Pictures wait if two came for one refresh about this often a second.
 * (Once now and then is how the app's clock and the screen's drift apart.) */
const UNEVEN = 2;
/** What's left of that count after each refresh: it looks back a second. */
const UNEVEN_FADES = 0.985;
/** The screen refreshes no more (a hidden page) after this long, in ms. */
const NO_REFRESH = 100;

/** A picture came out of the decoder: draw it, or keep it for a refresh. */
function pace(w, picture) {
  if (++w.came === 2) w.uneven++;
  w.queue.push(picture);
  const refreshing = watching && performance.now() - lastRefresh < NO_REFRESH;
  if (!refreshing || w.uneven < UNEVEN) { drawQueued(w); return; }
  if (!w.draws && w.queue.length === 1) drawVideo(w, w.queue.shift());
  // (Drawn and not skipped: it may have resized the window.)
  while (w.queue.length > MOST_QUEUED) drawVideo(w, w.queue.shift());
  clearTimeout(w.queueTimer);
  if (w.queue.length) w.queueTimer = setTimeout(() => drawQueued(w), NO_REFRESH);
}

/** Draw all that wait, without waiting for more refreshes. */
function drawQueued(w) {
  while (w.queue.length) drawVideo(w, w.queue.shift());
}

/** The screen has refreshed: the next picture's turn. */
function nextPicture(w) {
  w.draws = 0;
  w.came = 0;
  w.uneven *= UNEVEN_FADES;
  if (w.queue.length) drawVideo(w, w.queue.shift());
}

// ---- Enlarging
//
// A full-screen game may have fewer pixels than the screen (a lower
// resolution, in the game or in WebDE's settings). The browser enlarges
// canvases softly; games and films are enlarged here instead (enlarge.js).
// Not text and other things that hold still: they'd look sharpened.
/** Full screen, this many video pictures in a row make a game or a film (a
 * page that scrolls stops sooner): three seconds at 60 a second. */
const MOVING = 180;
/** Enlarged by less than this, nobody sees a difference. */
const ENLARGED = 1.05;
/** A picture may take this long to enlarge, in ms. A refresh of a 60 Hz
 * screen is 16.7, and decoding and the page need some of it. */
const LONGEST_ENLARGING = 4;
/** Pictures enlarged at once to find out, after a single one: what they take
 * longer than it is their drawing, without the wait for the GPU's answer. */
const TRIAL = 5;
/** This is done up to so many times (the GPU may be busy with something else,
 * or still slow from idling), and the quickest counts. */
const TRIALS = 3;
/** A single one that takes this long (ms) needs no more trials. */
const HOPELESS = 100;
/** Too slow, it's tried again after this long (ms)... */
const TRY_AGAIN = 10_000;
/** ...up to this often: then it isn't just busy. */
const MOST_TRIES = 3;

/** undefined until it's needed, null if this browser can't. */
let enlarger;
/** Whether it's quick enough, by size enlarged to: { quick, tries, at }. */
const tried = new Map();

/** Settings → Streaming → Sharp upscaling. */
let sharp = true;

function quickEnough(w) {
  const { w: W, h: H } = w.fills, size = `${W}x${H}`;
  const last = tried.get(size), now = performance.now();
  if (last && (last.quick || last.tries === MOST_TRIES || now - last.at < TRY_AGAIN)) return last.quick;
  const timed = (pictures) => {
    const t0 = performance.now();
    for (let i = 0; i < pictures; i++) enlarger.draw(w.canvas, W, H);
    enlarger.finish();
    return performance.now() - t0;
  };
  timed(1); // the first has the shaders to prepare
  let best = Infinity;
  for (let i = 0; i < TRIALS && best > LONGEST_ENLARGING; i++) {
    const one = timed(1);
    if (one > HOPELESS) break;
    best = Math.min(best, (timed(1 + TRIAL) - one) / TRIAL);
  }
  const quick = best <= LONGEST_ENLARGING;
  tried.set(size, { quick, tries: (last?.tries ?? 0) + 1, at: now });
  console.debug(`enlarging to ${size}: ${best.toFixed(1)} ms, ${quick ? 'on' : 'off'}`);
  return quick;
}

function wantsEnlarging(w) {
  if (!sharp || !w.fills || w.moving < MOVING || w.shape?.areas.length) return false;
  if (Math.max(w.fills.w / w.canvas.width, w.fills.h / w.canvas.height) < ENLARGED) return false;
  if (enlarger === undefined) {
    try { enlarger = createEnlarger(); } catch (e) { enlarger = null; console.warn(e); }
  }
  return !!enlarger && quickEnough(w);
}

/** The window's picture has changed: show it enlarged, if it should be. */
function enlarge(w) {
  if (!wantsEnlarging(w)) { plain(w); return; }
  const { w: W, h: H } = w.fills;
  const picture = enlarger.draw(w.canvas, W, H);
  if (!picture) { enlarger = null; plain(w); return; }
  if (!w.big) {
    const own = new OffscreenCanvas(w.canvas.width, w.canvas.height), ctx = own.getContext('2d');
    ctx.drawImage(w.canvas, 0, 0);
    repaintWhenRestored(w, own);
    w.big = { canvas: w.canvas, ctx: w.ctx };
    w.canvas = own;
    w.ctx = ctx;
  }
  const { canvas, ctx } = w.big;
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  ctx.globalCompositeOperation = 'copy'; // not over the last one, which may show through
  ctx.drawImage(picture, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
}

/** The page's canvas shows the picture as it came again. */
function plain(w) {
  if (!w.big) return;
  const own = w.canvas;
  w.canvas = w.big.canvas;
  w.ctx = w.big.ctx;
  w.big = null;
  w.canvas.width = own.width;
  w.canvas.height = own.height;
  w.ctx.drawImage(own, 0, 0);
}

/** A video picture of which only parts are shown is drawn here first, and
 * they're copied over. Not clipped to them: on a GPU, Chromium then also fades
 * rows of pixels beside them, more with each picture. Every window's, as big as
 * the biggest was: each picture is copied right away. */
let aside = null;
function asideFor({ width, height }) {
  aside ??= new OffscreenCanvas(width, height).getContext('2d');
  const { canvas } = aside;
  if (canvas.width < width) canvas.width = width;
  if (canvas.height < height) canvas.height = height;
  return aside;
}

function drawVideo(w, { frame, meta, arrived }) {
  // Resized when the picture of the new size is ready, not before (a
  // resized canvas is blank).
  if (meta?.bw) resize(w.id, w, meta);
  // Video encoded at half size (smoothness preferred) is drawn twice
  // as big; full-size video can be a pixel larger (even sizes), which
  // the canvas crops.
  const k = Math.max(1, Math.round(w.canvas.width / frame.displayWidth));
  // Elsewhere the picture is exact (it has held still), and the video isn't.
  const parts = meta?.moves;
  const ctx = parts ? asideFor(w.canvas) : w.ctx;
  if (k === 1) ctx.drawImage(frame, 0, 0);
  else ctx.drawImage(frame, 0, 0, frame.displayWidth * k, frame.displayHeight * k);
  frame.close();
  cut(w, ctx, frame.timestamp);
  for (const [x, y, pw, ph] of parts ?? []) {
    w.ctx.clearRect(x, y, pw, ph); // (it may be see-through)
    w.ctx.drawImage(ctx.canvas, x, y, pw, ph, x, y, pw, ph);
  }
  if (w.fills) w.moving++;
  noteDraw(w, arrived);
  starts.drew(w.id, arrived);
  drawn(w, meta?.geometry);
  const r = w.pending.shift();
  if (r) r();
}

/** A see-through area came, for video frame `seq`: how see-through it is. */
function addArea(w, { seq, bw, bh, x, y }, bitmap) {
  let shape = w.shapes[w.shapes.length - 1];
  if (!shape || shape.seq !== seq) w.shapes.push(shape = { seq, bw, bh, areas: [] });
  if (!bitmap) return; // all solid
  // Kept as a canvas: drawn with every frame, a bitmap would be uploaded to
  // the GPU each time.
  const picture = new OffscreenCanvas(bitmap.width, bitmap.height);
  picture.getContext('2d').drawImage(bitmap, 0, 0);
  repaintWhenRestored(w, picture);
  bitmap.close();
  shape.areas.push({ x, y, picture });
}

/** Video has no see-through parts: erase them from the picture just drawn on
 * `ctx`, frame `seq`. */
function cut(w, ctx, seq) {
  while (w.shapes.length && w.shapes[0].seq <= seq) w.shape = w.shapes.shift();
  // (Of another size: the next one is on its way.)
  if (!w.shape || w.shape.bw !== w.canvas.width || w.shape.bh !== w.canvas.height) return;
  ctx.globalCompositeOperation = 'destination-out';
  for (const a of w.shape.areas) ctx.drawImage(a.picture, a.x, a.y);
  ctx.globalCompositeOperation = 'source-over';
}

function onFrame(buf) {
  const arrived = performance.now();
  const dv = new DataView(buf);
  const id = dv.getUint32(1, true);
  const seq = dv.getUint32(5, true);
  const bw = dv.getUint32(9, true);
  const bh = dv.getUint32(13, true);
  const codec = dv.getUint8(17);
  const flags = dv.getUint8(18);
  const key = (flags & KEY) !== 0;
  const more = (flags & MORE) !== 0; // more regions of this frame follow
  const [x, y, fw, fh] = [21, 25, 29, 33].map((o) => dv.getUint32(o, true));
  const data = new Uint8Array(buf, HEADER);
  if (!more) stats.frames++;
  stats.bytes += buf.byteLength;
  if (isVideo(codec)) stats.video++;
  if (codec === HEVC) stats.hevc++;
  const w = wins.get(id);
  if (!w) {
    missed.add(id);
    if (!more) ack(id, seq);
    return;
  }
  if (flags & SHAPE) {
    // For the video frame that follows.
    const bitmap = data.length ? createImageBitmap(new Blob([data], { type: MIME[codec] })) : Promise.resolve(null);
    bitmap.catch(() => {});
    w.chain = w.chain
      .then(async () => addArea(w, { seq, bw, bh, x, y }, await bitmap))
      .catch((e) => frameFailed(id, e));
    return;
  }
  // Video frames are acknowledged on arrival: the decoder pipelines them,
  // and the host should see network latency, not decoding time. Unless
  // decoding or drawing falls behind, then acks wait for it (and the host
  // slows down). (Not going by the decoder's own queue: it's empty while
  // frames wait before it, or its pictures after it, seconds late.)
  const early = isVideo(codec) && w.dec && w.dec.state === 'configured' && w.undrawn - w.queue.length < MOST_WAITING && !w.needKey;
  if (isVideo(codec)) w.undrawn++;
  if (early) ack(id, seq);
  // The geometry sent just before this frame belongs to it.
  let geometry = null;
  if (w.geometry) { geometry = w.geometry; w.geometry = null; clearTimeout(w.geoTimer); }
  if (!more) starts.came(id);
  const f = { bw, bh, codec, key, x, y, fw, fh, data, seq, geometry, moves: w.moves, arrived };
  // A frame's still regions are shown together, once all have come and
  // been decoded: drawn one by one, a scrolling window showed its top at
  // the new position and its bottom at the old one (tearing).
  if (!isVideo(codec)) {
    if (w.parts.length && w.parts[0].seq !== seq) w.parts = []; // a lost tail
    w.parts.push(f);
    if (more) return;
    const parts = w.parts;
    f.geometry = parts.map((p) => p.geometry).filter(Boolean).pop() || null;
    w.parts = [];
    // Decoding starts now, in parallel; drawing waits its turn.
    const decoded = Promise.all(parts.map((p) => {
      const mime = MIME[p.codec];
      if (!mime) return Promise.reject(new Error(`unknown codec ${p.codec}`));
      return createImageBitmap(new Blob([p.data], { type: mime }), { colorSpaceConversion: 'none' });
    }));
    decoded.catch(() => {});
    w.chain = w.chain
      .then(() => drawStill(id, w, f, parts, decoded))
      .catch((e) => frameFailed(id, e))
      .then(() => ack(id, seq, arrived));
    return;
  }
  // A window's frames are applied in order.
  w.chain = w.chain
    .then(() => apply(id, w, f))
    .catch((e) => frameFailed(id, e))
    .then(() => {
      if (early || more) return;
      if (w.undrawn - w.queue.length < MOST_WAITING || !w.lastVideo) { ack(id, seq, arrived); return; }
      const limit = new Promise((resolve) => setTimeout(resolve, LONGEST_WAIT));
      Promise.race([w.lastVideo, limit]).then(() => ack(id, seq, arrived));
    });
}

function resize(id, w, f) {
  if (w.canvas.width !== f.bw || w.canvas.height !== f.bh) {
    w.canvas.width = f.bw;
    w.canvas.height = f.bh;
    w.resized = { w: f.bw, h: f.bh }; // told with the frame (releaseGeometry)
  }
}

/** Every video picture that came is drawn.
 *
 * A workaround, to go once the encoders are fixed: Apple's (on Linux, seen on
 * an M3) doesn't say in its H.264 that pictures come in order, so a hardware
 * decoder keeps the last few back until more come. None do: the host waits for
 * the still picture that waits here, and the window froze for good.
 * https://github.com/aurora-silicon/linux/issues/9287
 *
 * A decoder that gave nothing out for LONGEST_WAIT is made to. (One that is
 * only slow gives something out meanwhile, and is left alone: once flushed, a
 * decoder can only go on from a keyframe.) */
async function videoDrawn(w) {
  const last = w.lastVideo.then(() => true);
  let before;
  do {
    before = w.undrawn;
    let timer;
    const limit = new Promise((resolve) => { timer = setTimeout(resolve, LONGEST_WAIT); });
    const all = await Promise.race([last, limit]);
    clearTimeout(timer);
    if (all) return;
  } while (w.undrawn < before);
  const dec = w.dec;
  if (dec?.state === 'configured') {
    w.needKey = true;
    // (Fails if it's closed meanwhile: that lets the pictures go as well.)
    await dec.flush().catch(() => {});
    drawQueued(w);
  }
  await last;
}

/** Draw a frame's still regions in one go. */
async function drawStill(id, w, f, parts, decoded) {
  const bmps = await decoded;
  // After any video picture still being decoded.
  if (w.lastVideo) { await videoDrawn(w); w.lastVideo = null; }
  resize(id, w, f);
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    w.ctx.clearRect(p.x, p.y, p.fw, p.fh);
    w.ctx.drawImage(bmps[i], p.x, p.y);
    bmps[i].close();
  }
  // (Once it's known for a game, a moment's rest changes nothing.)
  if (w.moving < MOVING) w.moving = 0;
  starts.drew(id, f.arrived);
  drawn(w, f.geometry);
}

/** A video frame: to the window's decoder (drawn when it comes out). */
async function apply(id, w, f) {
  if (!w.dec || w.dec.state === 'closed') { w.dec = videoDecoder(id, w, f.codec); w.needKey = true; }
  // Another codec starts with a keyframe: the decoder is set up for it then
  // (what it decodes already comes out as before). Without one it waits.
  else if (w.decCodec !== f.codec) {
    if (f.key) { w.dec.configure(CONFIG[f.codec]); w.decCodec = f.codec; } else w.needKey = true;
  }
  if (w.needKey && !f.key) {
    requestKey(id, w);
    // Skipped, but its geometry still applies.
    if (f.geometry) post({ t: 'meta', id: w.id, geometry: f.geometry });
    w.undrawn--;
    return;
  }
  w.needKey = false;
  const shown = new Promise((resolve) => w.pending.push(resolve)).then(() => { w.undrawn--; });
  if (w.decStart.size > 64) w.decStart.clear();
  w.decStart.set(f.seq, performance.now());
  if (w.sizes.size > 64) w.sizes.clear();
  const grow = w.canvas.width !== f.bw || w.canvas.height !== f.bh;
  if (grow || f.geometry || f.moves) w.sizes.set(f.seq, { ...(grow ? { bw: f.bw, bh: f.bh } : {}), geometry: f.geometry, moves: f.moves });
  w.dec.decode(new EncodedVideoChunk({ type: f.key ? 'key' : 'delta', timestamp: f.seq, data: f.data }));
  // Not waited for here (the decoder must be kept fed), only by a still
  // frame that comes next: it must be drawn after.
  w.lastVideo = shown;
}

// Video decoding speed. Some browsers (or setups without hardware
// decoding) take too long per frame for smooth games; the page tells the
// user once.
const decode = { avg: 0, n: 0, warned: false };
function noteDecode(ms) {
  decode.avg = decode.n ? decode.avg * 0.95 + ms * 0.05 : ms;
  decode.n++;
  if (!decode.warned && decode.n > 120 && decode.avg > 25) {
    decode.warned = true;
    post({ t: 'slow_decode', ms: Math.round(decode.avg) });
  }
}

// Which video pictures are seen: one drawn over before the screen refreshed
// never is (and another stays for two refreshes: a stutter, though every
// frame came). `bunched`: those that had come right before the next one, so
// the connection is to blame, not this browser. Unless the screen's refreshes
// were late as well: a browser held up gets round to several frames at once,
// however evenly they came. Counted while video plays.
const shown = { drawn: 0, refreshes: 0, skipped: 0, bunched: 0 };
const WARM_UP = 2000; // ms a video's first pictures (and the decoder) get to settle
let watching = 0, lastDraw = 0, between = 0; // watching: since when
let lastRefresh = 0, refreshTook = 0; // and how long after the one before it was
/** Refreshes further apart than this (ms) mean the browser is held up: even a
 * screen of 30 Hz is quicker. */
const LATE_REFRESH = 40;
const starts = watchStarts(
  (start) => send(JSON.stringify({ t: 'start', ...start })),
  (then) => { if (typeof requestAnimationFrame === 'function') requestAnimationFrame(then); },
);
function noteDraw(w, arrived) {
  const now = performance.now(), apart = arrived - w.lastIn;
  if (apart < 200) between = between ? between * 0.95 + apart * 0.05 : apart;
  const counts = watching && now - watching > WARM_UP;
  if (counts) shown.drawn++;
  if (w.draws++ && counts) {
    shown.skipped++;
    if (apart < between / 2 && Math.max(refreshTook, now - lastRefresh) < LATE_REFRESH) shown.bunched++;
  }
  w.lastIn = arrived;
  lastDraw = now;
  if (!watching && typeof requestAnimationFrame === 'function') {
    watching = lastRefresh = now;
    refreshTook = 0;
    requestAnimationFrame(refreshed);
  }
}
function refreshed() {
  const now = performance.now();
  refreshTook = now - lastRefresh;
  lastRefresh = now;
  for (const w of wins.values()) nextPicture(w);
  if (now - lastDraw > 500) { watching = 0; return; }
  if (now - watching > WARM_UP) shown.refreshes++;
  requestAnimationFrame(refreshed);
}

function closed() {
  ws = null;
  for (const id of [...wins.keys()]) resetWin(id);
  post({ t: 'close' });
}

// Closed now, without waiting for the other end to agree (it can't).
function drop() {
  const sock = ws;
  if (!sock) return;
  sock.onopen = sock.onmessage = sock.onclose = null;
  sock.close();
  closed();
}

setInterval(() => {
  const quiet = ws?.readyState === WebSocket.OPEN ? Math.round(performance.now() - heard) : 0;
  post({ t: 'stats', ...stats, shown: shown.refreshes ? { ...shown } : null, decode_ms: decode.n ? Math.round(decode.avg * 10) / 10 : null, quiet });
  if (quiet > SILENT_DROP) drop();
  starts.tick();
  stats.frames = stats.bytes = stats.video = stats.hevc = 0;
  shown.drawn = shown.refreshes = shown.skipped = shown.bunched = 0;
}, 1000);

self.onmessage = (e) => {
  const m = e.data;
  switch (m.t) {
    case 'connect': connect(m.url); break;
    case 'close': if (ws) ws.close(); break;
    case 'send': send(m.data); break;
    case 'picture': sendPicture(m.data); break;
    case 'canvas': {
      const w = newWin(m.canvas);
      w.id = m.id;
      wins.set(m.id, w);
      repaintWhenRestored(w, m.canvas);
      if (missed.delete(m.id)) send(JSON.stringify({ t: 'keyframe', id: m.id }));
      break;
    }
    case 'fills': {
      const w = wins.get(m.id);
      if (!w) break;
      w.fills = m.w ? { w: m.w, h: m.h } : null;
      if (!w.fills) w.moving = 0;
      enlarge(w);
      break;
    }
    case 'sharp':
      sharp = m.on;
      for (const w of wins.values()) enlarge(w);
      break;
    case 'drop': resetWin(m.id); starts.gone(m.id); wins.delete(m.id); missed.delete(m.id); break;
    case 'drain': {
      // Resolves when the socket's send buffer is small again (uploads).
      const check = () => {
        if (!ws || ws.bufferedAmount < (8 << 20)) post({ t: 'drained', n: m.n });
        else setTimeout(check, 20);
      };
      check();
      break;
    }
    default: break;
  }
};
