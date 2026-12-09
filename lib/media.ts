// Videos without a sound track: VideoHelperSuite's loader raises "VHS failed to extract audio" for them, and every
// video workflow reads the clip's audio. Such a video gets a silent track here (the picture is copied, not
// re-encoded) before it is uploaded. Needs ffmpeg on PATH (the launcher adds tools\ffmpeg) or in FFMPEG_PATH;
// without it the video is sent as it is.
import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { StoredFile } from "./http.ts";

const ffmpeg = () => process.env.FFMPEG_PATH || "ffmpeg";

function run(args: string[]): Promise<{ code: number | null; stderr: string; missing: boolean }> {
  return new Promise((resolve) => {
    // turbopackIgnore: the program is a runtime path, not a project file to trace into the build.
    execFile(/* turbopackIgnore: true */ ffmpeg(), args, { windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout: 300_000 }, (error, _stdout, stderr) => {
      const missing = (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
      resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stderr: String(stderr), missing });
    });
  });
}

// true/false from ffmpeg's stream list; null when ffmpeg is not available or cannot read the file.
export function streamsHaveAudio(ffmpegLog: string): boolean | null {
  if (!/Stream #\d+:\d+/.test(ffmpegLog)) return null;
  return /Stream #\d+:\d+[^\n]*: Audio:/.test(ffmpegLog);
}

export async function hasAudio(path: string): Promise<boolean | null> {
  const { stderr, missing } = await run(["-hide_banner", "-i", path]);
  return missing ? null : streamsHaveAudio(stderr);
}

export async function withAudioTrack(video: StoredFile): Promise<StoredFile> {
  if ((await hasAudio(video.path)) !== false) return video;
  // Next to the upload, so the upload's cleanup removes it too. MP4/MOV keep the picture as it is; others go to MKV.
  const ext = /^\.(mp4|mov|m4v)$/i.test(extname(video.path)) ? extname(video.path) : ".mkv";
  const out = join(dirname(video.path), `with-audio-${basename(video.path, extname(video.path))}${ext}`);
  const result = await run(["-hide_banner", "-loglevel", "error", "-y", "-i", video.path, "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo",
    "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "aac", "-b:a", "96k", "-shortest", out]);
  if (result.code !== 0) return video;
  await stat(out);
  // Uploads read the bytes from path; name and type describe the new file.
  const name = `${basename(video.name, extname(video.name))}${ext}`;
  return new StoredFile(new Blob([]), name, ext === ".mkv" ? "video/x-matroska" : video.type || "video/mp4", out);
}
