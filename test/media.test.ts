import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { StoredFile } from "../lib/http.ts";
import { hasAudio, streamsHaveAudio, withAudioTrack } from "../lib/media.ts";

test("ffmpeg's stream list tells a silent video from one with sound", () => {
  const silent = "Input #0, mov,mp4\n  Stream #0:0[0x1](und): Video: h264 (Main), yuv420p, 1280x720, 29.97 fps\n";
  const sound = silent + "  Stream #0:1[0x2](und): Audio: aac (LC), 48000 Hz, stereo, fltp\n";
  assert.equal(streamsHaveAudio(silent), false);
  assert.equal(streamsHaveAudio(sound), true);
  assert.equal(streamsHaveAudio("C:/x.mp4: No such file or directory"), null);
});

let ffmpeg = true;
try { execFileSync(process.env.FFMPEG_PATH || "ffmpeg", ["-version"], { stdio: "ignore" }); } catch { ffmpeg = false; }

test("a silent video gets a silent track and keeps its picture", { skip: !ffmpeg && "ffmpeg is not on PATH" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "openjutsu-media-"));
  try {
    const src = join(dir, "clip");
    // two seconds of a test pattern, no audio, in a file with no extension (as the upload temp files are)
    execFileSync(process.env.FFMPEG_PATH || "ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=24:duration=2", "-c:v", "libx264", "-f", "mp4", src]);
    assert.equal(await hasAudio(src), false);
    const out = await withAudioTrack(new StoredFile(new Blob([]), "clip.mp4", "video/mp4", src));
    assert.notEqual(out.path, src);
    assert.ok(existsSync(out.path));
    assert.equal(await hasAudio(out.path), true);
    const again = await withAudioTrack(out);
    assert.equal(again.path, out.path, "a video with sound is left alone");
    copyFileSync(out.path, join(dir, "keep.mkv"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
