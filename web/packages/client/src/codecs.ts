// The video codecs WebDE sends, as the browser's decoder is set up for them
// (net-worker.js), and whether this browser decodes them.

/** High profile, level 5.2: anything up to 4K at 60 fps. */
export const AVC: VideoDecoderConfig = { codec: 'avc1.640034', optimizeForLatency: true, hardwareAcceleration: 'no-preference' };
/** Main profile, level 5.1 (main tier): up to 4K at 60 fps. */
export const HEV: VideoDecoderConfig = { ...AVC, codec: 'hev1.1.6.L153.B0' };

/** Whether this browser decodes video set up so (WebCodecs, on secure pages). */
export async function decodes(config: VideoDecoderConfig): Promise<boolean> {
  try {
    return typeof VideoDecoder !== 'undefined' && (await VideoDecoder.isConfigSupported(config)).supported === true;
  } catch { return false; }
}

let hevcSupport: Promise<boolean> | null = null;

/** Whether this browser decodes HEVC. Most only do on a GPU that does. */
export function canDecodeHevc(): Promise<boolean> {
  hevcSupport ??= decodes(HEV);
  return hevcSupport;
}
