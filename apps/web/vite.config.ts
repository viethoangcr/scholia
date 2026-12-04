import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [tailwindcss(), react()],
  server: {
    proxy: {
      "/v1": {
        target: "http://localhost:8787",
        ws: true,
      },
      "/health": "http://localhost:8787",
    },
  },
});
