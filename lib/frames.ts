// Character pictures taken from a video: which moments to sample, how sharp each frame is, and which to keep.
// Pure functions, so the page and the tests share them; the page does the seeking and drawing.

export const FRAME_SAMPLES = 16;
// Score frames on a small grey copy: enough for focus and exposure, cheap to compute 16 times.
export const SCORE_SIDE = 256;

// Evenly spread moments, keeping clear of the first and last 4% (fades, black frames, title cards).
export function sampleTimes(duration: number, count = FRAME_SAMPLES): number[] {
  if (!(duration > 0)) return [0];
  const margin = duration * 0.04;
  const span = duration - 2 * margin;
  const n = Math.max(1, Math.min(count, Math.floor(duration * 24)));
  return Array.from({ length: n }, (_, i) => margin + (n === 1 ? span / 2 : (span * i) / (n - 1)));
}

// Grey levels from RGBA pixels (Rec. 601 luma).
export function luma(rgba: ArrayLike<number>, width: number, height: number): Float32Array {
  const grey = new Float32Array(width * height);
  for (let i = 0, p = 0; i < grey.length; i++, p += 4) grey[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
  return grey;
}

export type FrameScore = { sharpness: number; brightness: number; contrast: number; score: number };

// Variance of the Laplacian measures focus and motion blur; frames too dark, blown out or flat are pushed down.
// The centre counts double: the person usually is there, and a sharp background behind a blurred face is no use.
export function scoreFrame(grey: Float32Array, width: number, height: number): FrameScore {
  let sum = 0, sumSq = 0;
  for (const v of grey) { sum += v; sumSq += v * v; }
  const n = grey.length || 1;
  const brightness = sum / n;
  const contrast = Math.sqrt(Math.max(0, sumSq / n - brightness * brightness));
  let lap = 0, lapSq = 0, weights = 0;
  for (let y = 1; y < height - 1; y++) {
    const cy = Math.abs(y / height - 0.5) < 0.3;
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const l = grey[i - width] + grey[i + width] + grey[i - 1] + grey[i + 1] - 4 * grey[i];
      const w = cy && Math.abs(x / width - 0.5) < 0.3 ? 2 : 1;
      lap += w * l; lapSq += w * l * l; weights += w;
    }
  }
  const mean = weights ? lap / weights : 0;
  const sharpness = weights ? lapSq / weights - mean * mean : 0;
  const exposure = brightness < 30 ? brightness / 30 : brightness > 230 ? (255 - brightness) / 25 : 1;
  const flat = Math.min(1, contrast / 20);
  return { sharpness, brightness, contrast, score: Math.log1p(sharpness) * Math.max(0, exposure) * flat };
}

// The best frame, or for several pictures of one person the best frame in each equal stretch of the video,
// so the pictures come from different moments and usually show different angles of the head.
export function pickFrames(scores: number[], count: number): number[] {
  if (!scores.length || count < 1) return [];
  if (count === 1) return [scores.indexOf(Math.max(...scores))];
  const picks: number[] = [];
  const k = Math.min(count, scores.length);
  for (let b = 0; b < k; b++) {
    const from = Math.floor((b * scores.length) / k);
    const to = Math.floor(((b + 1) * scores.length) / k);
    let best = from;
    for (let i = from; i < to; i++) if (scores[i] > scores[best]) best = i;
    picks.push(best);
  }
  return picks;
}

export const isVideoFile = (file: { type: string; name: string }) => file.type.startsWith("video/") || /\.(mp4|mov|mkv|webm|avi)$/i.test(file.name);
export const isImageFile = (file: { type: string; name: string }) => file.type.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(file.name);
