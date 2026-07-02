import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// base must match the GitHub repo name for Pages:
// https://neha-rani-r.github.io/pipeline-pulse/
export default defineConfig({
  base: "/pipeline-pulse/",
  plugins: [react(), tailwindcss()],
});
