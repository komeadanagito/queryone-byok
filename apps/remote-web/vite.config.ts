import { readFileSync } from "node:fs";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const mobileBuild = process.env.VITE_MOBILE === "1";

export default defineConfig({
  base: "./",
  plugins: [
    react(),
    tailwindcss(),
    !mobileBuild && {
      name: "queryone-browser-install",
      apply: "build",
      generateBundle() {
        this.emitFile({
          type: "asset",
          fileName: "manifest.webmanifest",
          source: readFileSync(path.resolve(import.meta.dirname, "manifest.webmanifest")),
        });
      },
      transformIndexHtml() {
        return [
          { tag: "link", attrs: { rel: "manifest", href: "./manifest.webmanifest" } },
          { tag: "link", attrs: { rel: "apple-touch-icon", href: "./icon-256.png" } },
        ];
      },
    },
  ],
  resolve: {
    alias: {
      "~": path.resolve(import.meta.dirname, "src"),
    },
  },
  build: {
    outDir: path.resolve(
      import.meta.dirname,
      mobileBuild ? "dist-mobile" : "../../crates/remote-client/app",
    ),
    emptyOutDir: true,
    sourcemap: false,
    target: "es2022",
    rollupOptions: {
      output: {
        manualChunks: undefined,
      },
    },
  },
});
