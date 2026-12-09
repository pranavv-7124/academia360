/**
 * Face detection and matching for the browser demo (the real backend uses OpenCV YuNet + SFace).
 * face-api turns a face into 128 numbers; two photos of one person are close together
 * (Euclidean distance under about 0.55).
 */
import * as faceapi from "@vladmandic/face-api";

export const SAME_PERSON = 0.55;     // distance at or below: same person
export const WITH_EVIDENCE = 0.62;   // up to this: accepted only when the card's ID number, name and college match (older card photos)
export const CLEAR_MISMATCH = 0.68;  // distance above: clearly a different person
export const DUPLICATE = 0.42;       // distance at or below: almost certainly one person

export class FaceError extends Error {}

let ready: Promise<void> | null = null;
function load() {
  ready ??= (async () => {
    const base = new URL("./models/", document.baseURI).href;
    const tf = faceapi.tf as any;
    const ok = await Promise.resolve(tf.setBackend("webgl")).catch(() => false);
    if (!ok) await tf.setBackend("cpu");
    await tf.ready();
    const loadNet = async (net: { loadFromWeightMap: (m: any) => void }, name: string) => {
      const res = await fetch(base + name + ".json");
      if (!res.ok) throw new Error(`Face model ${name} could not be loaded`);
      const { weights, data } = await res.json();
      const bin = Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0));
      net.loadFromWeightMap(tf.io.decodeWeights(bin.buffer, weights));
    };
    await Promise.all([
      loadNet(faceapi.nets.ssdMobilenetv1, "ssd_mobilenetv1_model"),
      loadNet(faceapi.nets.faceLandmark68Net, "face_landmark_68_model"),
      loadNet(faceapi.nets.faceRecognitionNet, "face_recognition_model"),
    ]);
  })();
  return ready;
}

export type Face = { descriptor: number[]; yaw: number; box: { x: number; y: number; width: number; height: number }; area: number };

async function bitmap(blob: Blob): Promise<HTMLCanvasElement> {
  const bmp = await createImageBitmap(blob).catch(() => { throw new FaceError("That file isn't a readable image. Use a JPG or PNG photo."); });
  const scale = Math.min(1, 1024 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
  return c;
}

export async function facesIn(blob: Blob): Promise<{ faces: Face[]; canvas: HTMLCanvasElement }> {
  await load();
  const canvas = await bitmap(blob);
  const found = await faceapi.detectAllFaces(canvas, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.5 })).withFaceLandmarks().withFaceDescriptors();
  const faces = found.map((f) => {
    const p = f.landmarks.positions;
    const eye = (a: number, b: number) => { const pts = p.slice(a, b); return { x: pts.reduce((s, q) => s + q.x, 0) / pts.length }; };
    const re = eye(36, 42), le = eye(42, 48), nose = p[30];
    const dist = Math.abs(le.x - re.x) || 1;
    const b = f.detection.box;
    return { descriptor: Array.from(f.descriptor), yaw: (nose.x - (re.x + le.x) / 2) / dist, box: { x: b.x, y: b.y, width: b.width, height: b.height }, area: b.width * b.height };
  }).sort((a, b) => b.area - a.area);
  return { faces, canvas };
}

export async function oneFace(blob: Blob, what: string) {
  const { faces, canvas } = await facesIn(blob);
  if (!faces.length) throw new FaceError(`No face found in the ${what}. Use a sharp, well-lit photo where the face is clearly visible.`);
  if (what !== "ID card" && faces.length > 1 && faces[1].area / faces[0].area > 0.25) throw new FaceError(`More than one face is visible in the ${what}. Make sure only you are in frame.`);
  return { face: faces[0], canvas };
}

export const distance = (a: number[], b: number[]) => Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]) ** 2, 0));

/** Square JPEG crop around the face, for the profile photo. */
export async function cropJpeg(canvas: HTMLCanvasElement, face: Face, size = 256): Promise<Blob> {
  const { x, y, width, height } = face.box;
  const side = Math.max(width, height) * 1.8;
  const cx = x + width / 2, cy = y + height / 2;
  const c = document.createElement("canvas");
  c.width = c.height = size;
  c.getContext("2d")!.drawImage(canvas, cx - side / 2, cy - side / 2, side, side, 0, 0, size, size);
  return new Promise((r) => c.toBlob((b) => r(b!), "image/jpeg", 0.85));
}
