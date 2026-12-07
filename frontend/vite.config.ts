import { defineConfig, type IndexHtmlTransformContext } from "vite";
import react from "@vitejs/plugin-react";
import { createHash } from "node:crypto";
import { fileURLToPath, URL } from "node:url";

function cacheBustRelativeAssets() {
  return {
    name: "cache-bust-relative-assets",
    transformIndexHtml: {
      order: "post" as const,
      handler(html: string, ctx: IndexHtmlTransformContext) {
        const h = createHash("sha256");
        const bundle = ctx.bundle ?? {};
        for (const key of Object.keys(bundle).sort()) {
          const item = bundle[key];
          if (item.type === "chunk") h.update(item.code);
          else h.update(item.source);
        }
        const v = `v=${h.digest("hex").slice(0, 10)}`;
        return html
          .replace(/src="\.\/app\.js"/g, `src="app.js?${v}"`)
          .replace(/href="\.\/style\.css"/g, `href="style.css?${v}"`);
      },
    },
  };
}

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  base: "./",
  plugins: [react(), cacheBustRelativeAssets()],
  build: {
    outDir: fileURLToPath(new URL("../views/dashboard", import.meta.url)),
    emptyOutDir: true,
    assetsDir: ".",
    assetsInlineLimit: 100000,
    target: "esnext",
    cssCodeSplit: false,
    minify: "esbuild",
    sourcemap: false,
    rollupOptions: {
      input: fileURLToPath(new URL("index.html", import.meta.url)),
      output: {
        entryFileNames: "app.js",
        chunkFileNames: "app.js",
        assetFileNames: (info) => {
          const name = info.name || "";
          return name.endsWith(".css") ? "style.css" : "assets/[name][extname]";
        },
        inlineDynamicImports: true,
      },
    },
  },
});
