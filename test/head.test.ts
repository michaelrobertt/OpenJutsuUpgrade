import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { nodeByTitle } from "../lib/advanced.ts";
import { HEAD_LORA, headPrompt, pruneHead, withHeadLora, type HeadSettings } from "../lib/head.ts";
import { addIdentity, applyIdentity, checkIdentity, identityLines, referenceCount } from "../lib/identity.ts";
import { applyModel, DEFAULT_MODEL } from "../lib/model.ts";
import { isLink, pruneSimple, type ApiGraph } from "../lib/simple.ts";
import { pruneFace } from "../lib/face.ts";

const load = (name: string): ApiGraph => JSON.parse(readFileSync(new URL(`../workflows/${name}.api.json`, import.meta.url), "utf8"));
const settings: HeadSettings = { resolution: "736p", seed: 7, clipSeconds: 6, margin: "normal", longHair: true, pasteBack: true, target: "head" };

function assertLinked(graph: ApiGraph) {
  for (const [id, node] of Object.entries(graph)) {
    for (const [name, value] of Object.entries(node.inputs)) if (isLink(value)) assert.ok(graph[value[0]], `${id}.${name} links to missing ${value[0]}`);
  }
}

const refImages = (graph: ApiGraph, ref: string) => Object.keys(graph[ref].inputs).filter((k) => k.startsWith("ref_images.")).sort();

test("head swap: whole frame regenerated, source guide on every clip, no grey reference", () => {
  const { graph, views } = pruneHead(load("object"), settings, { extras: [0], closeUp: false });
  assertLinked(graph);
  assert.deepEqual(views, []);
  const id = (t: string) => nodeByTitle(graph, t);
  // As the LoRA was trained: the whole frame is generated, the source only guides it.
  assert.equal(graph.head_full_frame.class_type, "SolidMask");
  assert.equal(graph.head_full_frame.inputs.value, 1);
  assert.deepEqual(graph[id("Edit latent (source + mask + audio)")].inputs.mask, ["head_full_frame", 0]);
  const guide = graph.head_guide;
  assert.equal(guide.class_type, "MiniMaxH3AddGuide");
  // On every clip, from the first frame the clip generates: later clips start with frames carried over.
  assert.deepEqual(guide.inputs.positive, [id("Apply Clip Context"), 0]);
  assert.deepEqual(guide.inputs.frame_idx, [id("Apply Clip Context"), 1]);
  assert.deepEqual(guide.inputs.image, ["head_guide_frames", 0]);
  assert.deepEqual(graph.head_guide_frames.inputs.image, [id("Source clip (frames + audio)"), 0]);
  assert.deepEqual(graph.head_guide_frames.inputs.batch_index, [id("Apply Clip Context"), 1]);
  assert.deepEqual(graph[id("Guider")].inputs.conditioning, ["head_guide", 0]);
  // Paste back keeps the old AND the new head and hair (tracked in the generated clip), so longer hair survives.
  assert.deepEqual(graph.head_new_hair_track.inputs.images, [id("Decode Video"), 0]);
  assert.deepEqual(graph.head_union.inputs.destination, ["head_old", 0]);
  assert.deepEqual(graph.head_paste.inputs.mask, ["head_paste_mask", 0]);
  const ref = graph[id("Reference Conditioning")].inputs;
  assert.equal(ref["ref_videos.ref_video_0"], undefined);
  assert.equal(ref["ref_video_audios.ref_video_audio_0"], undefined);
  assert.ok(!Object.values(graph).some((n) => n.class_type === "H3GreyMannequins"));
  assert.equal(graph[id("SAM: what to change")].inputs.text, "head");
  assert.equal(graph[id("Tracked area")].inputs.max_people, 1);
  assert.deepEqual(graph[id("Grow mask")].inputs.mask, ["head_and_hair", 0]);
  assert.deepEqual(ref.prompt, ["head_prompt", 0]);
  assert.match(String(graph.head_prompt_a.inputs.string_a), /^head_swap:\n\nsubject_definitions:/);
  assert.deepEqual(graph[id("Trim Overlap")].inputs.images, ["head_paste", 0]);
  assert.ok(String(graph.head_run_name.inputs.string_b).includes("_head_normal_hair_paste"));
  // 736p asked: the LoRA only swaps at low resolution, so the plan runs at 480p.
  assert.equal(graph[id("Object Swap Plan (what to change)")].inputs.resolution, "480p");
});

test("head swap without long hair or paste back keeps the plain mask and decode", () => {
  const { graph } = pruneHead(load("object"), { ...settings, longHair: false, pasteBack: false }, { extras: [0], closeUp: false });
  assertLinked(graph);
  assert.deepEqual(graph[nodeByTitle(graph, "Grow mask")].inputs.mask, [nodeByTitle(graph, "Tracked area"), 0]);
  assert.deepEqual(graph[nodeByTitle(graph, "Trim Overlap")].inputs.images, [nodeByTitle(graph, "Decode Video"), 0]);
  assert.equal(graph.head_hair_track, undefined);
});

test("head swap with more angles and a close-up: references in order and named in the template", () => {
  const { graph, views } = pruneHead(load("object"), settings, { extras: [2], closeUp: true }, "abc");
  assertLinked(graph);
  const ref = nodeByTitle(graph, "Reference Conditioning");
  assert.deepEqual(refImages(graph, ref), ["ref_images.ref_image_0", "ref_images.ref_image_1", "ref_images.ref_image_2", "ref_images.ref_image_3"]);
  assert.deepEqual(views, ["identity_1_2", "identity_1_3"]);
  assert.equal(graph.identity_1_closeup.class_type, "H3FaceTrackCrop");
  const head = String(graph.head_prompt_a.inputs.string_a);
  assert.match(head, /<Picture 2> and <Picture 3> are more photos of <Subject 1>/);
  assert.match(head, /<Picture 4> is a close-up of <Subject 1>'s face and hair/);
  assert.ok(head.indexOf("<Picture 2>") < head.indexOf("Facial details of <Subject 1>:"));
  assert.ok(!Object.values(graph).some((n) => n.class_type === "RegexReplace"), "head mode writes the lines into its own template");
});

test("the Head Swap LoRA is added once on top of the chosen LoRAs", () => {
  const model = withHeadLora({ ...DEFAULT_MODEL });
  assert.deepEqual(model.loras.map((l) => l.name), [DEFAULT_MODEL.loras[0].name, HEAD_LORA]);
  assert.equal(withHeadLora(model).loras.length, 2);
  const { graph } = pruneHead(load("object"), settings);
  applyModel(graph, model);
  assertLinked(graph);
  assert.ok(Object.values(graph).some((n) => n.class_type === "LoraLoaderModelOnly" && n.inputs.lora_name === HEAD_LORA));
});

test("a missing default base model falls back to the installed INT4 file", async () => {
  const { installedModel } = await import("../lib/model.ts");
  assert.equal(installedModel(DEFAULT_MODEL.model, ["minimax_h3_ref2va_pruned_int4_convrot.safetensors"]), "minimax_h3_ref2va_pruned_int4_convrot.safetensors");
  assert.equal(installedModel(DEFAULT_MODEL.model, ["minimax/minimax_h3_ref2va_pruned_int8_convrot.safetensors"]), "minimax/minimax_h3_ref2va_pruned_int8_convrot.safetensors");
  assert.equal(installedModel("mine.safetensors", ["mine.safetensors", "x"]), "mine.safetensors");
  assert.equal(installedModel(DEFAULT_MODEL.model, []), DEFAULT_MODEL.model);
});

test("the head swap template keeps the LoRA's wording", () => {
  const { head, tail } = headPrompt([]);
  assert.ok(head.endsWith("Facial details of <Subject 1>:\n"));
  assert.ok(tail.includes("Replace only the entire head of <Subject 2>"));
  assert.ok(tail.endsWith("non_diegetic_music:\nN/A"));
});

test("simple swap: extra photos and a close-up become references 2-4 and the prompt names them", () => {
  const graph = pruneSimple(load("simple"), { role: "", noLipSync: false, resolution: "736p", motion: 512, seed: 0, clipSeconds: 6, hatFix: false, margin: "normal", target: "person" });
  const loads = applyIdentity(graph, "simple", 1, { extras: [2], closeUp: true }, "k");
  assertLinked(graph);
  assert.deepEqual(loads, [["identity_1_2", "identity_1_3"]]);
  const ref = nodeByTitle(graph, "Reference Conditioning");
  assert.equal(refImages(graph, ref).length, 4);
  const patchNode = graph[`${ref}_identity_prompt`];
  assert.equal(patchNode.class_type, "RegexReplace");
  assert.deepEqual(graph[ref].inputs.prompt, [`${ref}_identity_prompt`, 0]);
  // The same substitution in JavaScript terms: the lines go after the subject definitions.
  const sample = "subject_definitions:\n<Subject 1> is the person from <Picture 1>. They replace the singer.\n<Subject 2> is the setting.\n<Video 1> is the source.\n\nsummary:";
  const pattern = new RegExp(String(patchNode.inputs.regex_pattern));
  const out = sample.replace(pattern, String(patchNode.inputs.replace).replace("\\g<1>", "$1"));
  assert.ok(out.indexOf("<Subject 2> is the setting.") < out.indexOf("<Picture 2> and <Picture 3>"));
  assert.ok(out.indexOf("<Picture 4> is a close-up") < out.indexOf("<Video 1> is the source."));
  assert.ok(graph.identity_run_name, "other photos get their own saved clips");
});

test("no extra photos and no close-up leave the graph unchanged", () => {
  const graph = pruneSimple(load("simple"), { role: "", noLipSync: false, resolution: "736p", motion: 512, seed: 0, clipSeconds: 6, hatFix: false, margin: "normal", target: "person" });
  const before = JSON.stringify(graph);
  assert.deepEqual(applyIdentity(graph, "simple", 1, { extras: [0], closeUp: false }), [[]]);
  assert.equal(JSON.stringify(graph), before);
});

test("fix faces crops each extra photo like the main one", () => {
  const graph = pruneFace(load("face"), { style: "photo", seed: 0, chunkSeconds: 6.5 });
  applyIdentity(graph, "face", 1, { extras: [1], closeUp: true });
  assertLinked(graph);
  const ref = nodeByTitle(graph, "Reference Conditioning");
  const extra = graph[ref].inputs["ref_images.ref_image_1"] as [string, number];
  assert.equal(graph[extra[0]].class_type, "H3FaceTrackCrop");
  assert.equal(graph[extra[0]].inputs.identity_reference, undefined);
  assert.equal(refImages(graph, ref).length, 2, "no close-up: the face reference is already a crop");
});

test("H3's nine-reference limit is enforced", () => {
  assert.equal(referenceCount(4, { extras: [1, 0, 0, 0], closeUp: true }), 9);
  assert.doesNotThrow(() => checkIdentity(4, { extras: [1, 0, 0, 0], closeUp: true }));
  assert.throws(() => checkIdentity(4, { extras: [1, 1, 0, 0], closeUp: true }), /at most 9/);
  assert.throws(() => checkIdentity(1, { extras: [4], closeUp: false }), /at most 4 photos/);
});

test("advanced: every character's extras are numbered after all main photos", () => {
  const graph = load("advanced");
  // keep it simple: two characters' main photos as Picture 1 and 2
  const ref = nodeByTitle(graph, "Swap: reference conditioning");
  for (const k of ["ref_images.ref_image_2", "ref_images.ref_image_3"]) delete graph[ref].inputs[k];
  const { loads, lines } = addIdentity(graph, { reference: ref, pictures: [[nodeByTitle(graph, "Picture 1"), 0], [nodeByTitle(graph, "Picture 2"), 0]], identity: { extras: [1, 1], closeUp: false }, kind: "swap" });
  assert.deepEqual(loads, [["identity_1_2"], ["identity_2_2"]]);
  assert.match(lines.join("\n"), /<Picture 3> is another photo of <Subject 1>/);
  assert.match(lines.join("\n"), /<Picture 4> is another photo of <Subject 2>/);
});

test("identity lines say the outfit comes only from the main photo in a swap", () => {
  const swap = identityLines("swap", [{ subject: 1, main: 1, views: [2], closeUp: null }]).join(" ");
  assert.match(swap, /clothing comes only from <Picture 1>/);
  const head = identityLines("head", [{ subject: 1, main: 1, views: [2], closeUp: 3 }]).join(" ");
  assert.doesNotMatch(head, /clothing comes only/);
});
