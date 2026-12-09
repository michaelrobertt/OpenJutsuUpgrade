// Identity references: more photos of the same person, and a face close-up cropped from their main photo.
//
// MiniMax H3 sees each reference image scaled to the generation's pixel area ("match"), so in a full-body photo the face
// is a few dozen pixels wide and the likeness suffers. Extra photos from other angles, and a close-up of the face and
// hair, give H3 the identity at a usable size from several views. Each reference image costs about as many tokens as one
// latent frame of the video (a 6 s clip has 37), so a few more are cheap; H3 takes at most 9 (<Picture 1>-<Picture 9>).
import { createHash } from "node:crypto";
import { isLink, suffixRunName, type ApiGraph } from "./simple.ts";

export const MAX_REFERENCES = 9;
export const MAX_VIEWS = 4; // photos of one person, the main photo included

export type Identity = {
  extras: number[]; // per character, how many more photos of the same person
  closeUp: boolean; // add a face-and-hair close-up cropped from each character's main photo
};

export const NO_IDENTITY: Identity = { extras: [], closeUp: false };

export function referenceCount(characters: number, identity: Identity) {
  return characters + identity.extras.slice(0, characters).reduce((a, b) => a + b, 0) + (identity.closeUp ? characters : 0);
}

export function checkIdentity(characters: number, identity: Identity) {
  if (identity.extras.length > characters) throw new Error("Extra photos must belong to a character.");
  if (identity.extras.some((n) => !Number.isInteger(n) || n < 0 || n > MAX_VIEWS - 1)) throw new Error(`Use at most ${MAX_VIEWS} photos of each person.`);
  const total = referenceCount(characters, identity);
  if (total > MAX_REFERENCES) {
    throw new Error(`H3 takes at most ${MAX_REFERENCES} reference pictures; these settings need ${total}. Remove some extra photos${identity.closeUp ? " or turn off Face close-up" : ""}.`);
  }
}

// What the extra pictures are, for each person. "swap" keeps the outfit from the main photo; "face" and "head" only
// take the face and hair, so the other photos' clothing never matters.
export type IdentityKind = "swap" | "face" | "head";

export function identityLines(kind: IdentityKind, people: { subject: number; main: number; views: number[]; closeUp: number | null }[]) {
  const tag = (n: number) => `<Picture ${n}>`;
  const list = (items: string[]) => items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
  const lines: string[] = [];
  for (const p of people) {
    if (!p.views.length && p.closeUp === null) continue;
    const s = `<Subject ${p.subject}>`;
    if (p.views.length) lines.push(`${list(p.views.map(tag))} ${p.views.length > 1 ? "are more photos" : "is another photo"} of ${s}, the same person as in ${tag(p.main)}, from other angles, distances and expressions.`);
    if (p.closeUp !== null) lines.push(`${tag(p.closeUp)} is a close-up of ${s}'s face and hair, cropped from ${tag(p.main)}.`);
    const all = [p.main, ...p.views, ...(p.closeUp === null ? [] : [p.closeUp])].map(tag);
    lines.push(`Together, ${list(all)} define ${s}'s exact identity: face and skull shape, eyes, eyebrows, nose, mouth, jawline, ears, skin tone and texture, `
      + `facial hair, hairline, hairstyle and hair colour. This identity stays the same from every viewing angle, in profile and in three-quarter view, in every frame.`);
    lines.push(kind === "swap"
      ? `${s}'s clothing comes only from ${tag(p.main)}; the backgrounds, lighting and clothing of the other photos do not enter the scene.`
      : `The backgrounds, lighting and clothing of these photos do not enter the scene.`);
  }
  return lines;
}

// The extra photos get their own run, so a rerun with other photos never resumes from clips made without them.
export function identityKey(files: { bytes: Uint8Array }[], closeUp: boolean) {
  const hash = createHash("sha1");
  hash.update(closeUp ? "closeup" : "-");
  for (const f of files) hash.update(f.bytes);
  return hash.digest("hex").slice(0, 12);
}

type Options = {
  reference: string; // the MiniMaxH3ReferenceToVideo node id
  pictures: [string, number][]; // each character's main photo as it reaches H3, in <Picture> order
  subjects?: number[]; // the subject number of each character; default 1, 2, 3...
  identity: Identity;
  kind: IdentityKind;
  key?: string; // identityKey of the extra photos, for the run name
  crop?: (image: [string, number], id: string) => [string, number]; // face mode: how a photo becomes a reference
  patchPrompt?: boolean; // false: the caller writes the returned lines into its own prompt
};

// Mutates graph: adds a LoadImage per extra photo (titled "Picture k view j") and the close-ups as references, and
// tells H3 in the prompt which pictures show whom. Returns the LoadImage ids per character, for binding the uploads,
// and the prompt lines.
export function addIdentity(graph: ApiGraph, options: Options): { loads: string[][]; lines: string[] } {
  const { reference, pictures, identity, kind } = options;
  checkIdentity(pictures.length, identity);
  const ref = graph[reference]?.inputs;
  if (!ref || graph[reference].class_type !== "MiniMaxH3ReferenceToVideo") throw new Error(`Node ${reference} is not the H3 reference conditioning.`);
  // <Picture n> is the n-th reference image in slot order; pruning can leave gaps, so close them first.
  const slots = Object.keys(ref).filter((k) => k.startsWith("ref_images.ref_image_")).sort((a, b) => Number(a.split("_").at(-1)) - Number(b.split("_").at(-1)));
  const links = slots.map((k) => ref[k]);
  for (const k of slots) delete ref[k];
  links.forEach((link, i) => { ref[`ref_images.ref_image_${i}`] = link; });
  let next = links.length;
  const loads: string[][] = [];
  const people: Parameters<typeof identityLines>[1] = [];
  pictures.forEach((main, k) => {
    const subject = options.subjects?.[k] ?? k + 1;
    const mainNumber = Object.entries(ref).find(([name, value]) => name.startsWith("ref_images.") && isLink(value) && value[0] === main[0] && value[1] === main[1]);
    if (!mainNumber) throw new Error(`Character ${k + 1}'s photo does not reach the H3 reference conditioning.`);
    const person = { subject, main: Number(mainNumber[0].split("_").at(-1)) + 1, views: [] as number[], closeUp: null as number | null };
    const ids: string[] = [];
    for (let j = 0; j < (identity.extras[k] ?? 0); j++) {
      const id = `identity_${k + 1}_${j + 2}`;
      graph[id] = { class_type: "LoadImage", inputs: { image: "" }, _meta: { title: `Picture ${k + 1} view ${j + 2}` } };
      ids.push(id);
      ref[`ref_images.ref_image_${next}`] = options.crop ? options.crop([id, 0], `${id}_face`) : [id, 0];
      person.views.push(++next);
    }
    if (identity.closeUp && kind !== "face") {
      const id = `identity_${k + 1}_closeup`;
      graph[id] = { class_type: "H3FaceTrackCrop", inputs: {
        images: main, detector: "bbox\\face_yolov8m.pt", fallback_detector: "segm\\person_yolov8m-seg.pt", fallback_head_frac: 0.5,
        // 2.2 face heights: the whole head with the hair and a little neck, at a size H3 does not shrink.
        confidence: 0.3, crop_factor: 2.2, canvas_width: 768, canvas_height: 768, canvas_mode: "manual",
        smooth_window: 1, size_smooth_window: 1, smooth_method: "gaussian", size_mode: "per_frame",
        identity_track: false, identity_threshold: 0.28, select: "largest",
      }, _meta: { title: `Face close-up of picture ${k + 1}` } };
      ref[`ref_images.ref_image_${next}`] = [id, 0];
      person.closeUp = ++next;
    }
    loads.push(ids);
    people.push(person);
  });
  const lines = identityLines(kind, people);
  if (lines.length && options.patchPrompt !== false) {
    if (!isLink(ref.prompt)) throw new Error("The H3 reference conditioning has no linked prompt.");
    const id = `${reference}_identity_prompt`;
    // After the subject definitions, so every <Subject n> is already introduced. Python's re.sub reads \g<1>.
    graph[id] = { class_type: "RegexReplace", inputs: {
      string: ref.prompt, regex_pattern: "(subject_definitions:\\n(?:<Subject \\d+>[^\\n]*\\n)*)",
      replace: `\\g<1>${lines.join("\n")}\n`, case_insensitive: false, multiline: false, dotall: false, count: 1,
    }, _meta: { title: "Identity: which pictures show whom" } };
    ref.prompt = [id, 0];
  }
  if (lines.length && Object.values(graph).some((node) => node.class_type === "MiniMaxH3ChainPlanModern")) {
    suffixRunName(graph, "identity_run_name", `_id${options.key ?? referenceCount(pictures.length, identity)}`, "Run name for these identity references");
  }
  return { loads, lines };
}

// Where each workflow's references are. Simple and Advanced send the photos as they are; Fix faces sends a face crop of
// each photo (node "Face from picture 1"), so its extra photos are cropped the same way and need no close-up.
export type IdentityWorkflow = "simple" | "advanced" | "face";

export function applyIdentity(graph: ApiGraph, workflow: IdentityWorkflow, characters: number, identity: Identity, key?: string): string[][] {
  if (!identity.closeUp && !identity.extras.some((n) => n > 0)) return identity.extras.map(() => []);
  const byTitle = (title: string) => {
    const id = Object.keys(graph).find((k) => graph[k]._meta?.title === title);
    if (!id) throw new Error(`Workflow has no "${title}" node.`);
    return id;
  };
  if (workflow === "face") {
    const crop = byTitle("Face from picture 1");
    return addIdentity(graph, {
      reference: byTitle("Reference Conditioning"), pictures: [[crop, 0]], identity: { ...identity, closeUp: false }, kind: "face", key,
      crop: (image, id) => {
        const { identity_reference: _, ...inputs } = graph[crop].inputs;
        graph[id] = { class_type: graph[crop].class_type, inputs: { ...inputs, images: image }, _meta: { title: `Face from ${id}` } };
        return [id, 0];
      },
    }).loads;
  }
  const reference = byTitle(workflow === "simple" ? "Reference Conditioning" : "Swap: reference conditioning");
  const pictures = Array.from({ length: characters }, (_, k) => [byTitle(`Picture ${k + 1}`), 0] as [string, number]);
  return addIdentity(graph, { reference, pictures, identity, kind: "swap", key }).loads;
}
