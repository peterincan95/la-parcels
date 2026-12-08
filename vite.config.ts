import react from "@vitejs/plugin-react";
import { defineConfig, type PluginOption } from "vite";

export default defineConfig(async ({ command }) => {
  const plugins: PluginOption[] = [react()];
  // The dev editor is a local linked package, only loaded by the dev server,
  // so builds (including CI, which doesn't have it) never need it.
  if (command === "serve") {
    // @ts-ignore: a local JS package without types
    const { default: devEditor } = await import("carto-dev-editor/vite");
    plugins.push(
      devEditor({
        copy: ["src/strings.js"],
        css: ["src/styles.css"],
        config: ["src/config.js"],
      }),
    );
  }
  return {
    // Relative paths, because GitHub Pages serves the site from a subfolder.
    base: "./",
    server: { port: 5195 },
    plugins,
  };
});
