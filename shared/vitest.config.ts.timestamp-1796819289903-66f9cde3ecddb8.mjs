// vitest.config.ts
import { fileURLToPath } from "node:url";
import { mergeConfig, defineConfig as defineConfig2, configDefaults } from "file:///home/i460/luminary/shared/node_modules/vitest/dist/config.js";

// vite.config.ts
import { defineConfig } from "file:///home/i460/luminary/shared/node_modules/vite/dist/node/index.js";
import { resolve } from "node:path";
import dts from "file:///home/i460/luminary/shared/node_modules/vite-plugin-dts/dist/index.mjs";
import autoExternal from "file:///home/i460/luminary/shared/node_modules/rollup-plugin-auto-external/index.js";
import { visualizer } from "file:///home/i460/luminary/shared/node_modules/rollup-plugin-visualizer/dist/plugin/index.js";
var __vite_injected_original_dirname = "/home/i460/luminary/shared";
var vite_config_default = defineConfig({
  // dts is used to generate typescript declaration files
  // autoExternal is used to exclude dependencies from the bundle
  plugins: [dts(), autoExternal(), visualizer({ open: false })],
  // Open visualiser when reviewing build bundle size
  build: {
    lib: {
      entry: resolve(__vite_injected_original_dirname, "src/index.ts"),
      name: "luminary-shared",
      fileName: "index"
    },
    copyPublicDir: false,
    minify: false
  }
});

// vitest.config.ts
var __vite_injected_original_import_meta_url = "file:///home/i460/luminary/shared/vitest.config.ts";
var vitest_config_default = mergeConfig(
  vite_config_default,
  defineConfig2({
    test: {
      globals: true,
      environment: "jsdom",
      exclude: [...configDefaults.exclude, "e2e/*"],
      root: fileURLToPath(new URL("./", __vite_injected_original_import_meta_url)),
      setupFiles: ["vitest.localstorage.ts", "vitest.setup.ts"],
      coverage: {
        provider: "v8",
        exclude: [
          "playwright.config.ts",
          "postcss.config.js",
          "tailwind.config.ts",
          ".eslintrc.cjs",
          "src/main.ts",
          "src/analytics.ts",
          "src/analytics/**",
          "src/assets/vite-plugins/**",
          "src/auth.ts",
          "src/guards/**",
          "src/util/waitUntilAuth0IsLoaded.ts"
        ]
      }
    }
  })
);
export {
  vitest_config_default as default
};
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsidml0ZXN0LmNvbmZpZy50cyIsICJ2aXRlLmNvbmZpZy50cyJdLAogICJzb3VyY2VzQ29udGVudCI6IFsiY29uc3QgX192aXRlX2luamVjdGVkX29yaWdpbmFsX2Rpcm5hbWUgPSBcIi9ob21lL2k0NjAvbHVtaW5hcnkvc2hhcmVkXCI7Y29uc3QgX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lID0gXCIvaG9tZS9pNDYwL2x1bWluYXJ5L3NoYXJlZC92aXRlc3QuY29uZmlnLnRzXCI7Y29uc3QgX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ltcG9ydF9tZXRhX3VybCA9IFwiZmlsZTovLy9ob21lL2k0NjAvbHVtaW5hcnkvc2hhcmVkL3ZpdGVzdC5jb25maWcudHNcIjtpbXBvcnQgeyBmaWxlVVJMVG9QYXRoIH0gZnJvbSBcIm5vZGU6dXJsXCI7XG5pbXBvcnQgeyBtZXJnZUNvbmZpZywgZGVmaW5lQ29uZmlnLCBjb25maWdEZWZhdWx0cyB9IGZyb20gXCJ2aXRlc3QvY29uZmlnXCI7XG5pbXBvcnQgdml0ZUNvbmZpZyBmcm9tIFwiLi92aXRlLmNvbmZpZ1wiO1xuXG5leHBvcnQgZGVmYXVsdCBtZXJnZUNvbmZpZyhcbiAgICB2aXRlQ29uZmlnLFxuICAgIGRlZmluZUNvbmZpZyh7XG4gICAgICAgIHRlc3Q6IHtcbiAgICAgICAgICAgIGdsb2JhbHM6IHRydWUsXG4gICAgICAgICAgICBlbnZpcm9ubWVudDogXCJqc2RvbVwiLFxuICAgICAgICAgICAgZXhjbHVkZTogWy4uLmNvbmZpZ0RlZmF1bHRzLmV4Y2x1ZGUsIFwiZTJlLypcIl0sXG4gICAgICAgICAgICByb290OiBmaWxlVVJMVG9QYXRoKG5ldyBVUkwoXCIuL1wiLCBpbXBvcnQubWV0YS51cmwpKSxcbiAgICAgICAgICAgIHNldHVwRmlsZXM6IFtcInZpdGVzdC5sb2NhbHN0b3JhZ2UudHNcIiwgXCJ2aXRlc3Quc2V0dXAudHNcIl0sXG4gICAgICAgICAgICBjb3ZlcmFnZToge1xuICAgICAgICAgICAgICAgIHByb3ZpZGVyOiBcInY4XCIsXG4gICAgICAgICAgICAgICAgZXhjbHVkZTogW1xuICAgICAgICAgICAgICAgICAgICBcInBsYXl3cmlnaHQuY29uZmlnLnRzXCIsXG4gICAgICAgICAgICAgICAgICAgIFwicG9zdGNzcy5jb25maWcuanNcIixcbiAgICAgICAgICAgICAgICAgICAgXCJ0YWlsd2luZC5jb25maWcudHNcIixcbiAgICAgICAgICAgICAgICAgICAgXCIuZXNsaW50cmMuY2pzXCIsXG4gICAgICAgICAgICAgICAgICAgIFwic3JjL21haW4udHNcIixcbiAgICAgICAgICAgICAgICAgICAgXCJzcmMvYW5hbHl0aWNzLnRzXCIsXG4gICAgICAgICAgICAgICAgICAgIFwic3JjL2FuYWx5dGljcy8qKlwiLFxuICAgICAgICAgICAgICAgICAgICBcInNyYy9hc3NldHMvdml0ZS1wbHVnaW5zLyoqXCIsXG4gICAgICAgICAgICAgICAgICAgIFwic3JjL2F1dGgudHNcIixcbiAgICAgICAgICAgICAgICAgICAgXCJzcmMvZ3VhcmRzLyoqXCIsXG4gICAgICAgICAgICAgICAgICAgIFwic3JjL3V0aWwvd2FpdFVudGlsQXV0aDBJc0xvYWRlZC50c1wiLFxuICAgICAgICAgICAgICAgIF0sXG4gICAgICAgICAgICB9LFxuICAgICAgICB9LFxuICAgIH0pLFxuKTtcbiIsICJjb25zdCBfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZGlybmFtZSA9IFwiL2hvbWUvaTQ2MC9sdW1pbmFyeS9zaGFyZWRcIjtjb25zdCBfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZmlsZW5hbWUgPSBcIi9ob21lL2k0NjAvbHVtaW5hcnkvc2hhcmVkL3ZpdGUuY29uZmlnLnRzXCI7Y29uc3QgX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ltcG9ydF9tZXRhX3VybCA9IFwiZmlsZTovLy9ob21lL2k0NjAvbHVtaW5hcnkvc2hhcmVkL3ZpdGUuY29uZmlnLnRzXCI7aW1wb3J0IHsgZGVmaW5lQ29uZmlnIH0gZnJvbSBcInZpdGVcIjtcbmltcG9ydCB7IHJlc29sdmUgfSBmcm9tIFwibm9kZTpwYXRoXCI7XG5pbXBvcnQgZHRzIGZyb20gXCJ2aXRlLXBsdWdpbi1kdHNcIjtcbmltcG9ydCBhdXRvRXh0ZXJuYWwgZnJvbSBcInJvbGx1cC1wbHVnaW4tYXV0by1leHRlcm5hbFwiO1xuaW1wb3J0IHsgdmlzdWFsaXplciB9IGZyb20gXCJyb2xsdXAtcGx1Z2luLXZpc3VhbGl6ZXJcIjtcblxuLy8gaHR0cHM6Ly92aXRlanMuZGV2L2NvbmZpZy9cbmV4cG9ydCBkZWZhdWx0IGRlZmluZUNvbmZpZyh7XG4gICAgLy8gZHRzIGlzIHVzZWQgdG8gZ2VuZXJhdGUgdHlwZXNjcmlwdCBkZWNsYXJhdGlvbiBmaWxlc1xuICAgIC8vIGF1dG9FeHRlcm5hbCBpcyB1c2VkIHRvIGV4Y2x1ZGUgZGVwZW5kZW5jaWVzIGZyb20gdGhlIGJ1bmRsZVxuICAgIHBsdWdpbnM6IFtkdHMoKSwgYXV0b0V4dGVybmFsKCksIHZpc3VhbGl6ZXIoeyBvcGVuOiBmYWxzZSB9KV0sIC8vIE9wZW4gdmlzdWFsaXNlciB3aGVuIHJldmlld2luZyBidWlsZCBidW5kbGUgc2l6ZVxuICAgIGJ1aWxkOiB7XG4gICAgICAgIGxpYjoge1xuICAgICAgICAgICAgZW50cnk6IHJlc29sdmUoX19kaXJuYW1lLCBcInNyYy9pbmRleC50c1wiKSxcbiAgICAgICAgICAgIG5hbWU6IFwibHVtaW5hcnktc2hhcmVkXCIsXG4gICAgICAgICAgICBmaWxlTmFtZTogXCJpbmRleFwiLFxuICAgICAgICB9LFxuICAgICAgICBjb3B5UHVibGljRGlyOiBmYWxzZSxcbiAgICAgICAgbWluaWZ5OiBmYWxzZSxcbiAgICB9LFxufSk7XG4iXSwKICAibWFwcGluZ3MiOiAiO0FBQW9RLFNBQVMscUJBQXFCO0FBQ2xTLFNBQVMsYUFBYSxnQkFBQUEsZUFBYyxzQkFBc0I7OztBQ0RzTSxTQUFTLG9CQUFvQjtBQUM3UixTQUFTLGVBQWU7QUFDeEIsT0FBTyxTQUFTO0FBQ2hCLE9BQU8sa0JBQWtCO0FBQ3pCLFNBQVMsa0JBQWtCO0FBSjNCLElBQU0sbUNBQW1DO0FBT3pDLElBQU8sc0JBQVEsYUFBYTtBQUFBO0FBQUE7QUFBQSxFQUd4QixTQUFTLENBQUMsSUFBSSxHQUFHLGFBQWEsR0FBRyxXQUFXLEVBQUUsTUFBTSxNQUFNLENBQUMsQ0FBQztBQUFBO0FBQUEsRUFDNUQsT0FBTztBQUFBLElBQ0gsS0FBSztBQUFBLE1BQ0QsT0FBTyxRQUFRLGtDQUFXLGNBQWM7QUFBQSxNQUN4QyxNQUFNO0FBQUEsTUFDTixVQUFVO0FBQUEsSUFDZDtBQUFBLElBQ0EsZUFBZTtBQUFBLElBQ2YsUUFBUTtBQUFBLEVBQ1o7QUFDSixDQUFDOzs7QURwQjZKLElBQU0sMkNBQTJDO0FBSS9NLElBQU8sd0JBQVE7QUFBQSxFQUNYO0FBQUEsRUFDQUMsY0FBYTtBQUFBLElBQ1QsTUFBTTtBQUFBLE1BQ0YsU0FBUztBQUFBLE1BQ1QsYUFBYTtBQUFBLE1BQ2IsU0FBUyxDQUFDLEdBQUcsZUFBZSxTQUFTLE9BQU87QUFBQSxNQUM1QyxNQUFNLGNBQWMsSUFBSSxJQUFJLE1BQU0sd0NBQWUsQ0FBQztBQUFBLE1BQ2xELFlBQVksQ0FBQywwQkFBMEIsaUJBQWlCO0FBQUEsTUFDeEQsVUFBVTtBQUFBLFFBQ04sVUFBVTtBQUFBLFFBQ1YsU0FBUztBQUFBLFVBQ0w7QUFBQSxVQUNBO0FBQUEsVUFDQTtBQUFBLFVBQ0E7QUFBQSxVQUNBO0FBQUEsVUFDQTtBQUFBLFVBQ0E7QUFBQSxVQUNBO0FBQUEsVUFDQTtBQUFBLFVBQ0E7QUFBQSxVQUNBO0FBQUEsUUFDSjtBQUFBLE1BQ0o7QUFBQSxJQUNKO0FBQUEsRUFDSixDQUFDO0FBQ0w7IiwKICAibmFtZXMiOiBbImRlZmluZUNvbmZpZyIsICJkZWZpbmVDb25maWciXQp9Cg==
