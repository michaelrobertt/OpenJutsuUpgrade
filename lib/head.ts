// Total head swap: only the head and hair of the main person change; body, clothes, hands, background and sound stay.
//
// Built from workflows/object.api.json (Object swap), changed by title, following the Head Swap LoRA's own guide:
// - The LoRA (minimax_h3_head_swap_v1.0_r32, trigger "head_swap:") regenerates the WHOLE frame, reading the original
//   body, pose, expressions and mouth from the frame-aligned source clip given as a MiniMaxH3AddGuide. So the edit
//   latent's mask is the whole frame. A head-only masked edit (the first version) let the guide pull the masked
//   head back to the original person, and could not grow hair past the original hair's outline.
// - Every clip gets the guide, starting after the frames it carries over from the clip before, so later clips stay
//   aligned with the source body; anchored at frame 0 it would overwrite that already-swapped prefix.
// - Paste back puts the original pixels back outside the union of the OLD head (SAM on the source, with headroom and,
//   with Long hair, the old hair) and the NEW head and hair (SAM on the generated clip, near the old head). Body,
//   clothes, hands and background are then the source itself, while new hair of any length is kept.
// - No grey mannequin and no native reference video: the LoRA must see the source only through the guide. The prompt
//   is the LoRA's own template with the reference face described.
import { nodeByTitle } from "./advanced.ts";
import { addIdentity, type Identity } from "./identity.ts";
import { setResolution, suffixRunName, type ApiGraph, type Resolution } from "./simple.ts";

export const HEAD_LORA = "minimax_h3_head_swap_v1.0_r32.safetensors";
export const HEAD_VIDEO = "Source video";
export const HEAD_PICTURE = "Picture 1";

// Grow at SAM's 1008 px canvas, and room above the head's top for taller hair, as a share of the head's height.
export const HEAD_MARGINS = { tight: { expand: 24, headroom: 0.15 }, normal: { expand: 40, headroom: 0.25 }, loose: { expand: 64, headroom: 0.4 } } as const;
export type HeadMargin = keyof typeof HEAD_MARGINS;

export type HeadSettings = {
  resolution: Resolution;
  seed: number;
  clipSeconds: number;
  margin: HeadMargin;
  longHair: boolean; // also track the hair and replace it where it falls outside the head
  pasteBack: boolean; // original pixels outside the head mask
  target: string; // what SAM tracks: "head" by default
};

export const DEFAULT_HEAD_TARGET = "head";

// The Head Swap LoRA swaps at low resolution only: its author runs it at ~512 px on the long edge. Tested on a selfie
// video with the same reference: at 736p (1312x736) the output was the original person, at 480p (864x480) the new
// head and hair. So head swap always generates at 480p, whatever resolution is chosen.
export const HEAD_RESOLUTION = "480p" as const;

// The Head Swap LoRA author's describer prompt, so "Facial details of <Subject 1>" reads as it did in their workflow.
const FACE_DETAILS = "Describe this face in a short comma-separated attribute list, in exactly this style: \"Male, oval face shape, average-sized head "
  + "with strong jawline, light brown skin, dark eyes, black tousled hair, silver hoop earring.\" Cover, in order: gender, head/face shape and "
  + "proportions (e.g. oval/round/square/heart-shaped, narrow/wide, jaw structure, whether the head reads as small/average/large relative to the "
  + "shoulders), skin tone, eye color, hair color and style, and any distinctive features (facial hair, jewelry, makeup, glasses, etc.). Only output "
  + "the description, nothing else.";

// The template from the LoRA's guide, verbatim except for the identity lines when there are more pictures of the head.
export function headPrompt(identityLines: string[]) {
  const head = "head_swap:\n\nsubject_definitions:\n\n<Subject 1> is the reference head identity from <Picture 1>, including the complete head, facial identity, "
    + "facial structure, head shape, hairstyle, hairline, skin appearance, proportions, and all distinctive visual features."
    + (identityLines.length ? `\n\n${identityLines.join("\n")}` : "")
    + "\n\nFacial details of <Subject 1>:\n";
  const tail = "\n\n<Subject 2> is the original person in <Video 1>, whose body, neck, clothing, pose, physical proportions below the head, actions, motion, timing, and interaction with the environment must remain unchanged.\n\n"
    + "<Video 1> is the source video for the target video edit, providing the original body performance, motion, camera movement, framing, timing, lighting, environment, scene composition, and temporal structure.\n\n"
    + "summary:\n\n[video editing + reference generation]\n\n"
    + "The target video is an edited version of <Video 1>. Replace only the entire head of <Subject 2> with the reference head identity defined by <Subject 1> from <Picture 1>. Preserve the source video's body, clothing, performance, motion, camera behavior, environment, lighting, timing, and composition.\n\n"
    + "retention_analysis:\n\n"
    + "<Subject 1> (appears throughout the target video): attribute_transfer - the complete head identity from <Picture 1>, including facial identity, facial structure, hairstyle, head shape, proportions, skin appearance, and distinctive features, is transferred consistently onto the body of <Subject 2>.\n\n"
    + "<Subject 2> (appears throughout the target video): partially_preserved - the original body, neck position, clothing, pose, motion, gestures, actions, and physical performance are preserved, while only the original head is replaced.\n\n"
    + "<Video 1> (entire target timeline): partially_preserved - the original video timing, body motion, camera movement, framing, lighting, background, environment, scene composition, and temporal structure are preserved; only the subject's head appearance is modified.\n\n"
    + "detailed_description:\n\n"
    + "Preserve <Video 1> as the complete temporal and compositional foundation of the target video. <Subject 2> retains the exact original body, clothing, pose, body proportions, movement, gestures, actions, speed, timing, and interaction with the environment.\n\n"
    + "Replace only the entire original head of <Subject 2> with <Subject 1>, the reference head identity from <Picture 1>. Preserve the complete recognizable identity of <Subject 1>, including facial structure, skull and head shape, hairstyle, hairline, skin appearance, facial proportions, eyes, eyebrows, nose, mouth, jawline, ears, and distinctive identifying features.\n\n"
    + "The transferred head follows the original head motion and performance of <Subject 2> throughout <Video 1>, including head rotation, tilt, pitch, yaw, natural translation, facial orientation, gaze direction, and perspective changes. Maintain anatomically correct head scale and a seamless connection between the transferred head and the original neck.\n\n"
    + "Preserve the lighting conditions of <Video 1> on the transferred head. The head naturally responds to changes in illumination, shadows, highlights, color temperature, exposure, depth of field, motion blur, occlusion, camera angle, and perspective while continuously maintaining the identity established by <Picture 1>.\n\n"
    + "Maintain strong temporal consistency across every frame. The identity, facial geometry, hairstyle, head size, skin appearance, and distinguishing features of <Subject 1> remain stable during motion and viewpoint changes. Prevent identity drift, facial morphing, hairstyle changes, head-size fluctuations, geometry instability, texture crawling, temporal flickering, frame-to-frame inconsistency, or sudden changes in facial appearance.\n\n"
    + "Do not alter the body, clothing, hands, pose, gestures, action, background, objects, environment, camera trajectory, framing, lens behavior, scene timing, or composition inherited from <Video 1>. The final result should appear as though <Subject 1>'s head naturally belonged to <Subject 2>'s body during the original recorded performance.\n\n"
    + "overall_soundscape:\n\nPreserve the original audiovisual timing and visible action structure of <Video 1>. No visual modifications are made outside the head replacement.\n\n"
    + "non_diegetic_music:\nN/A";
  return { head, tail };
}

export function pruneHead(source: ApiGraph, settings: HeadSettings, identity: Identity = { extras: [0], closeUp: true }, key?: string): { graph: ApiGraph; views: string[] } {
  const graph: ApiGraph = structuredClone(source);
  const id = (title: string) => nodeByTitle(graph, title);
  const drop = (...titles: string[]) => { for (const title of titles) delete graph[id(title)]; };
  const ref = graph[id("Reference Conditioning")].inputs;

  // No grey mannequin, no native reference video, no shot list: the LoRA reads the source through the guide only.
  delete ref["ref_videos.ref_video_0"];
  delete ref["ref_video_audios.ref_video_audio_0"];
  drop("Turn it grey (shape and movement only)", "Tracked area, tight (for the grey shape)", "Find this clip's cuts",
    "Write this clip's shot list (Qwen3-VL)", "Insert shot list into prompt", "Motion reference video (~512 px)", "Motion reference for this clip");

  // The head of the biggest person in each clip, with room above for taller hair.
  const margin = HEAD_MARGINS[settings.margin];
  graph[id("SAM: what to change")].inputs.text = settings.target.trim() || DEFAULT_HEAD_TARGET;
  Object.assign(graph[id("Tracked area")].inputs, { max_people: 1, headroom: margin.headroom, hold_frames: 2 });
  const grow = graph[id("Grow mask")].inputs;
  Object.assign(grow, { expand: margin.expand, fill_holes: true, tapered_corners: true });
  if (settings.longHair) {
    const sam = id("SAM 3.1"), frames = id("SAM frames for this clip"), head = id("Tracked area");
    graph.head_hair_text = { class_type: "CLIPTextEncode", inputs: { text: "hair", clip: [sam, 1] }, _meta: { title: "SAM: hair" } };
    graph.head_hair_track = { class_type: "SAM3_VideoTrack", inputs: { detection_threshold: 0.3, max_objects: 0, detect_interval: 1, images: [frames, 0], model: [sam, 0], conditioning: ["head_hair_text", 0] }, _meta: { title: "SAM 3.1 track hair" } };
    graph.head_hair_all = { class_type: "SAM3_TrackToMask", inputs: { object_indices: "", track_data: ["head_hair_track", 0] }, _meta: { title: "All hair" } };
    // Long hair reaches the shoulders and the back: search well below and around this head, never another person's.
    graph.head_hair_area = { class_type: "GrowMaskWithBlur", inputs: { expand: 160, incremental_expandrate: 0, tapered_corners: true, flip_input: false, blur_radius: 0, lerp_alpha: 1, decay_factor: 1, fill_holes: true, mask: [head, 0] }, _meta: { title: "Hair search area (head + 160 px)" } };
    graph.head_hair_near = { class_type: "MaskComposite", inputs: { x: 0, y: 0, operation: "multiply", destination: ["head_hair_all", 0], source: ["head_hair_area", 0] }, _meta: { title: "Only this head's hair" } };
    graph.head_and_hair = { class_type: "MaskComposite", inputs: { x: 0, y: 0, operation: "add", destination: [head, 0], source: ["head_hair_near", 0] }, _meta: { title: "Head + hair" } };
    grow.mask = ["head_and_hair", 0];
  }

  // The whole frame is regenerated, as the LoRA was trained (the head mask is kept for paste back and Check mask).
  graph.head_full_frame = { class_type: "SolidMask", inputs: { value: 1, width: 64, height: 64 }, _meta: { title: "Whole frame (the LoRA regenerates it all)" } };
  graph[id("Edit latent (source + mask + audio)")].inputs.mask = ["head_full_frame", 0];

  // More photos of the head and a close-up of it: extra references, described in the template.
  const { loads, lines } = addIdentity(graph, {
    reference: id("Reference Conditioning"), pictures: [[id(HEAD_PICTURE), 0]], identity, kind: "head", key, patchPrompt: false,
  });

  // The LoRA's template around the reference face's description.
  const describe = graph[id("Describe picture 1")].inputs;
  Object.assign(describe, { prompt: FACE_DETAILS, max_length: 160, sampling_mode: "off" });
  const { head, tail } = headPrompt(lines);
  graph.head_prompt_a = { class_type: "StringConcatenate", inputs: { string_a: head, string_b: [id("Describe picture 1"), 0], delimiter: "" }, _meta: { title: "Head swap prompt (subject 1)" } };
  graph.head_prompt = { class_type: "StringConcatenate", inputs: { string_a: ["head_prompt_a", 0], string_b: tail, delimiter: "" }, _meta: { title: "Head swap prompt (what H3 gets)" } };
  ref.prompt = ["head_prompt", 0];
  graph[id("Clip prompt (what H3 gets)")].inputs.source = ["head_prompt", 0];

  // The source clip as a frame-aligned guide on every clip, from the first frame this clip generates (Apply Clip
  // Context output 1: 0 on the first clip, the carried-over frames after it).
  const context = id("Apply Clip Context");
  graph.head_guide_frames = { class_type: "ImageFromBatch", inputs: {
    image: [id("Source clip (frames + audio)"), 0], batch_index: [context, 1], length: 4096,
  }, _meta: { title: "Source frames after the carried-over prefix" } };
  graph.head_guide = { class_type: "MiniMaxH3AddGuide", inputs: {
    positive: [context, 0], latent: [context, 3], vae: [id("Video VAE"), 0], image: ["head_guide_frames", 0], frame_idx: [context, 1],
  }, _meta: { title: "Head swap guide (this clip's source)" } };
  graph[id("Guider")].inputs.conditioning = ["head_guide", 0];

  if (settings.pasteBack) {
    const current = id("Current Clip"), decode = id("Decode Video"), trim = id("Trim Overlap"), sam = id("SAM 3.1");
    const size = { width: [current, 8], height: [current, 9], keep_proportions: false, upscale_method: "bilinear", crop: "disabled" };
    const blur = (expand: number, radius: number, mask: [string, number]) => ({ class_type: "GrowMaskWithBlur", inputs: { expand, incremental_expandrate: 0, tapered_corners: true, flip_input: false, blur_radius: radius, lerp_alpha: 1, decay_factor: 1, fill_holes: true, mask } });
    // The old head (and hair) at the video size.
    graph.head_old = { class_type: "ResizeMask", inputs: { mask: [id("Grow mask"), 0], ...size }, _meta: { title: "Old head at the video size" } };
    // The new head and hair, found by SAM in the generated clip, only near the old head (never another person).
    for (const [key, text] of [["head", "head"], ["hair", "hair"]] as const) {
      graph[`head_new_${key}_text`] = { class_type: "CLIPTextEncode", inputs: { text, clip: [sam, 1] }, _meta: { title: `SAM: new ${text}` } };
      graph[`head_new_${key}_track`] = { class_type: "SAM3_VideoTrack", inputs: { detection_threshold: 0.3, max_objects: 0, detect_interval: 1, images: [decode, 0], model: [sam, 0], conditioning: [`head_new_${key}_text`, 0] }, _meta: { title: `SAM 3.1 track the new ${text}` } };
      graph[`head_new_${key}_mask`] = { class_type: "SAM3_TrackToMask", inputs: { object_indices: "", track_data: [`head_new_${key}_track`, 0] }, _meta: { title: `New ${text}` } };
      graph[`head_new_${key}`] = { class_type: "ResizeMask", inputs: { mask: [`head_new_${key}_mask`, 0], ...size }, _meta: { title: `New ${text} at the video size` } };
    }
    graph.head_new_both = { class_type: "MaskComposite", inputs: { x: 0, y: 0, operation: "add", destination: ["head_new_head", 0], source: ["head_new_hair", 0] }, _meta: { title: "New head + hair" } };
    graph.head_near = { ...blur(240, 0, ["head_old", 0]), _meta: { title: "Around the old head (+240 px)" } };
    graph.head_new_near = { class_type: "MaskComposite", inputs: { x: 0, y: 0, operation: "multiply", destination: ["head_new_both", 0], source: ["head_near", 0] }, _meta: { title: "New head + hair near the old head" } };
    graph.head_union = { class_type: "MaskComposite", inputs: { x: 0, y: 0, operation: "add", destination: ["head_old", 0], source: ["head_new_near", 0] }, _meta: { title: "Old and new head + hair" } };
    graph.head_paste_mask = { ...blur(12, 8, ["head_union", 0]), _meta: { title: "Feathered paste mask" } };
    graph.head_paste = { class_type: "ImageCompositeMasked", inputs: { destination: [id("Source clip (frames + audio)"), 0], source: [decode, 0], x: 0, y: 0, resize_source: false, mask: ["head_paste_mask", 0] }, _meta: { title: "New head over the original frames" } };
    graph[trim].inputs.images = ["head_paste", 0];
  }

  const plan = graph[id("Object Swap Plan (what to change)")].inputs;
  Object.assign(plan, { mode: "change", target: "head", change_to: "head swap", keep_outline: false, seed: settings.seed, clip_seconds: settings.clipSeconds });
  setResolution(graph, id("Object Swap Plan (what to change)"), id(HEAD_VIDEO), HEAD_RESOLUTION);
  // The plan's run name knows neither this prompt nor these masks.
  suffixRunName(graph, "head_run_name", `_head_${settings.margin}${settings.longHair ? "_hair" : ""}${settings.pasteBack ? "_paste" : ""}`, "Run name for head swap");
  for (const [nodeId, node] of Object.entries(graph)) {
    for (const [name, value] of Object.entries(node.inputs)) {
      if (Array.isArray(value) && value.length === 2 && typeof value[0] === "string" && typeof value[1] === "number" && !graph[value[0]]) {
        throw new Error(`Head swap: node ${nodeId}.${name} still links to removed node ${value[0]}.`);
      }
    }
  }
  return { graph, views: loads[0] ?? [] };
}

// The Head Swap LoRA rides on top of whatever LoRAs are chosen (a speed LoRA, usually), unless it is already there.
export function withHeadLora<T extends { loras: { name: string; strength: number; enabled?: boolean }[] }>(model: T): T {
  return model.loras.some((l) => l.name.replaceAll("\\", "/").split("/").at(-1) === HEAD_LORA && l.enabled !== false) ? model
    : { ...model, loras: [...model.loras, { name: HEAD_LORA, strength: 1 }] };
}
