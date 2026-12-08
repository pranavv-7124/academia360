import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const DEMO = process.env.VITE_DEMO === "1";

// The browser demo matches faces itself, so it ships the face-api model weights next to the app.
// Each model becomes one JSON file (manifest + base64 weights): the demo host serves JSON but not .bin.
function demoFaceModels() {
  const src = resolve(__dirname, "node_modules/@vladmandic/face-api/model");
  const models = ["ssd_mobilenetv1_model", "face_landmark_68_model", "face_recognition_model"];
  let outDir = "dist";
  return {
    name: "demo-face-models",
    apply: "build" as const,
    configResolved(c: { build: { outDir: string } }) { outDir = c.build.outDir; },
    closeBundle() {
      const dest = resolve(__dirname, outDir, "models");
      mkdirSync(dest, { recursive: true });
      for (const m of models) {
        const manifest = JSON.parse(readFileSync(resolve(src, `${m}-weights_manifest.json`), "utf8"));
        const bins = manifest.flatMap((g: { paths: string[] }) => g.paths).map((f: string) => readFileSync(resolve(src, f)));
        const weights = manifest.flatMap((g: { weights: unknown[] }) => g.weights);
        writeFileSync(resolve(dest, `${m}.json`), JSON.stringify({ weights, data: Buffer.concat(bins).toString("base64") }));
      }
    },
  };
}

export default defineConfig({
  base: DEMO ? "./" : "/",
  plugins: [react(), tailwindcss(), ...(DEMO ? [demoFaceModels()] : [])],
  server: { port: 5173, proxy: { "/api": "http://127.0.0.1:8000" } },
});
