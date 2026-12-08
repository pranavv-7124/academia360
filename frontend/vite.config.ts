import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { copyFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const DEMO = process.env.VITE_DEMO === "1";

// The browser demo matches faces itself, so it ships the face-api model weights next to the app.
function demoFaceModels() {
  const src = resolve(__dirname, "node_modules/@vladmandic/face-api/model");
  const files = ["ssd_mobilenetv1_model", "face_landmark_68_model", "face_recognition_model"]
    .flatMap((m) => [`${m}-weights_manifest.json`, `${m}.bin`]);
  let outDir = "dist";
  return {
    name: "demo-face-models",
    apply: "build" as const,
    configResolved(c: { build: { outDir: string } }) { outDir = c.build.outDir; },
    closeBundle() {
      const dest = resolve(__dirname, outDir, "models");
      mkdirSync(dest, { recursive: true });
      for (const f of files) copyFileSync(resolve(src, f), resolve(dest, f));
    },
  };
}

export default defineConfig({
  base: DEMO ? "./" : "/",
  plugins: [react(), tailwindcss(), ...(DEMO ? [demoFaceModels()] : [])],
  server: { port: 5173, proxy: { "/api": "http://127.0.0.1:8000" } },
});
