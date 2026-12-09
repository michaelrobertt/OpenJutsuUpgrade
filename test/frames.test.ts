import assert from "node:assert/strict";
import test from "node:test";
import { isImageFile, isVideoFile, luma, pickFrames, sampleTimes, scoreFrame } from "../lib/frames.ts";

function picture(width: number, height: number, pixel: (x: number, y: number) => number) {
  const grey = new Float32Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) grey[y * width + x] = pixel(x, y);
  return grey;
}

test("samples stay inside the video, away from its ends, in order", () => {
  const times = sampleTimes(10, 16);
  assert.equal(times.length, 16);
  assert.ok(times[0] >= 0.4 - 1e-9 && times.at(-1)! <= 9.6 + 1e-9);
  assert.ok(times.every((t, i) => i === 0 || t > times[i - 1]));
  assert.deepEqual(sampleTimes(0), [0]);
  assert.equal(sampleTimes(0.1, 16).length, 2); // at most one sample per frame
});

test("a sharp frame outscores a blurred copy of it, and dark or flat frames score low", () => {
  const size = 64;
  const sharp = picture(size, size, (x, y) => ((x >> 2) + (y >> 2)) % 2 ? 200 : 60);
  const blurred = picture(size, size, (x, y) => 130 + 70 * Math.sin(x / 6) * Math.sin(y / 6));
  const dark = picture(size, size, (x, y) => ((x >> 2) + (y >> 2)) % 2 ? 12 : 2);
  const flat = picture(size, size, () => 128);
  const s = (g: Float32Array) => scoreFrame(g, size, size).score;
  assert.ok(s(sharp) > s(blurred));
  assert.ok(s(sharp) > s(dark));
  assert.equal(s(flat), 0);
});

test("luma reads RGBA in Rec. 601 weights", () => {
  assert.deepEqual([...luma([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255], 3, 1)].map((v) => Math.round(v)), [76, 150, 29]);
});

test("one pick is the best frame; several picks take the best of each stretch", () => {
  const scores = [1, 5, 2, 9, 3, 4, 8, 0, 7];
  assert.deepEqual(pickFrames(scores, 1), [3]);
  assert.deepEqual(pickFrames(scores, 3), [1, 3, 6]);
  assert.deepEqual(pickFrames([2, 1], 3), [0, 1]);
  assert.deepEqual(pickFrames([], 2), []);
});

test("files are told apart by type or extension", () => {
  assert.ok(isVideoFile({ type: "video/mp4", name: "a.mp4" }));
  assert.ok(isVideoFile({ type: "", name: "clip.MKV" }));
  assert.ok(!isVideoFile({ type: "image/png", name: "a.png" }));
  assert.ok(isImageFile({ type: "", name: "face.JPG" }));
});
