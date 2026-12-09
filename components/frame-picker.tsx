"use client";

// A character given as a video: sample frames, score their sharpness and exposure, and let the person pick the
// frames to use as pictures. The chosen frames are sent as PNGs, so every mode keeps taking pictures.
import { useEffect, useRef, useState } from "react";
import { FRAME_SAMPLES, SCORE_SIDE, luma, pickFrames, sampleTimes, scoreFrame } from "../lib/frames.ts";
import { timecode } from "../lib/simple.ts";

type Frame = { time: number; url: string; blob: Blob; score: number };

// The pictures go to H3 and the describer, which scale them down themselves; 2048 px keeps a small face usable.
const MAX_SIDE = 2048;

function seek(video: HTMLVideoElement, time: number) {
  return new Promise<void>((resolve, reject) => {
    const done = () => { video.removeEventListener("seeked", done); video.removeEventListener("error", fail); resolve(); };
    const fail = () => { video.removeEventListener("seeked", done); video.removeEventListener("error", fail); reject(new Error("The video could not be read.")); };
    video.addEventListener("seeked", done);
    video.addEventListener("error", fail);
    video.currentTime = time;
  });
}

async function readFrames(file: File, onFrame: (frame: Frame) => void, signal: { stop: boolean }) {
  const src = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = src;
  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadeddata = () => resolve();
      video.onerror = () => reject(new Error("This browser cannot play this video. Try an MP4 (H.264) or WebM file."));
    });
    const scale = Math.min(1, MAX_SIDE / Math.max(video.videoWidth, video.videoHeight));
    const full = document.createElement("canvas");
    full.width = Math.round(video.videoWidth * scale);
    full.height = Math.round(video.videoHeight * scale);
    const small = document.createElement("canvas");
    const s = SCORE_SIDE / Math.max(video.videoWidth, video.videoHeight);
    small.width = Math.max(8, Math.round(video.videoWidth * s));
    small.height = Math.max(8, Math.round(video.videoHeight * s));
    const fullCtx = full.getContext("2d")!;
    const smallCtx = small.getContext("2d", { willReadFrequently: true })!;
    for (const time of sampleTimes(video.duration, FRAME_SAMPLES)) {
      if (signal.stop) return;
      await seek(video, time);
      fullCtx.drawImage(video, 0, 0, full.width, full.height);
      smallCtx.drawImage(video, 0, 0, small.width, small.height);
      const pixels = smallCtx.getImageData(0, 0, small.width, small.height).data;
      const { score } = scoreFrame(luma(pixels, small.width, small.height), small.width, small.height);
      const blob = await new Promise<Blob>((resolve, reject) => full.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not save the frame."))), "image/png"));
      if (signal.stop) return;
      onFrame({ time, url: URL.createObjectURL(blob), blob, score });
    }
  } finally {
    URL.revokeObjectURL(src);
    video.removeAttribute("src");
    video.load();
  }
}

export function FramePicker({ file, count, label, onPick, onCancel }: {
  file: File; count: number; label: string; onPick: (files: File[]) => void; onCancel: () => void;
}) {
  const [frames, setFrames] = useState<Frame[]>([]);
  const [chosen, setChosen] = useState<number[]>([]);
  const [error, setError] = useState("");
  const [reading, setReading] = useState(true);
  const touched = useRef(false);
  const urls = useRef<string[]>([]);

  useEffect(() => {
    const signal = { stop: false };
    setFrames([]);
    setChosen([]);
    setError("");
    setReading(true);
    touched.current = false;
    readFrames(file, (frame) => {
      urls.current.push(frame.url);
      setFrames((list) => {
        const next = [...list, frame];
        // Keep the automatic choice current until the person picks by hand.
        if (!touched.current) setChosen(pickFrames(next.map((f) => f.score), count));
        return next;
      });
    }, signal).catch((e) => setError(e instanceof Error ? e.message : "The video could not be read.")).finally(() => setReading(false));
    return () => {
      signal.stop = true;
      for (const url of urls.current) URL.revokeObjectURL(url);
      urls.current = [];
    };
  }, [file, count]);

  function toggle(index: number) {
    touched.current = true;
    setChosen((list) => list.includes(index) ? list.filter((i) => i !== index)
      : count === 1 ? [index] : list.length < count ? [...list, index] : [...list.slice(1), index]);
  }

  function use() {
    const base = file.name.replace(/\.[^.]+$/, "").replace(/[^\w-]+/g, "_").slice(0, 40) || "character";
    onPick([...chosen].sort((a, b) => a - b).map((i) => new File([frames[i].blob], `${base}_${frames[i].time.toFixed(2)}s.png`, { type: "image/png" })));
  }

  const best = frames.length ? Math.max(...frames.map((f) => f.score)) : 1;
  return (
    <div className="frame-picker" role="dialog" aria-label={label}>
      <div className="row">
        <strong>{label}</strong>
        <small>{reading ? `Reading frames… ${frames.length}/${FRAME_SAMPLES}` : `${frames.length} frames · pick ${count === 1 ? "one" : `up to ${count}`}`}</small>
      </div>
      {error && <p className="error">{error}</p>}
      <div className="frame-grid">
        {frames.map((f, i) => {
          const order = chosen.indexOf(i);
          return (
            <button key={f.url} className={order >= 0 ? "on" : ""} onClick={() => toggle(i)} aria-pressed={order >= 0} aria-label={`Frame at ${timecode(f.time)}`}>
              <img src={f.url} alt="" />
              <span className="frame-time">{timecode(f.time)}</span>
              <i className="frame-score" style={{ width: `${Math.round((100 * f.score) / (best || 1))}%` }} title="Sharpness and exposure" />
              {order >= 0 && count > 1 && <b>{order + 1}</b>}
            </button>
          );
        })}
      </div>
      <p className="hint">
        The sharpest, best-lit frames are chosen for you{count > 1 ? ", one from each part of the video so the angles differ" : ""}. Pick frames where the face is
        clear, large and not covered{count > 1 ? "; a front view first, then three-quarter or side views" : ""}.
      </p>
      <div className="row">
        <button className="secondary" onClick={onCancel}>Cancel</button>
        <button className="primary" disabled={!chosen.length} onClick={use}>Use {chosen.length || ""} frame{chosen.length === 1 ? "" : "s"}</button>
      </div>
    </div>
  );
}
