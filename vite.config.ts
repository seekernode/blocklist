import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  define: { __APP_DISPLAY_NAME__: JSON.stringify("Block List") },
  resolve: {
    alias: {
      "@/ui": resolve(import.meta.dirname, "src/ui"),
      crypto: resolve(import.meta.dirname, "src/ui/crypto.ts"),
      "@renderer": resolve(import.meta.dirname, "src"),
      "@main": resolve(import.meta.dirname, "src/backend"),
    },
  },
  server: { port: 5174, strictPort: true },
  build: {
    outDir: "dist",
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, "index.html"),
        settings: resolve(import.meta.dirname, "settings.html"),
        break: resolve(import.meta.dirname, "break.html"),
        "heads-up": resolve(import.meta.dirname, "heads-up.html"),
      },
    },
  },
});
