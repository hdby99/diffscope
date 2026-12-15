import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import wails from "@wailsio/runtime/plugins/vite";

// https://vitejs.dev/config/
export default defineConfig({
  server: {
    host: "127.0.0.1",
    port: Number(process.env.WAILS_VITE_PORT) || 9245,
    strictPort: true,
  },
  plugins: [svelte(), wails("./bindings")],
  // The indexing worker loads grammars on demand, which needs ES modules.
  worker: { format: "es" },
  // A desktop app loads its JS from disk, so a large bundle is fine.
  build: { chunkSizeWarningLimit: 1500 },
});
