import { defineConfig } from "vitest/config";

// Test della copia locale e del motore di sincronizzazione (`npm test`).
export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify("test") },
  test: {
    environment: "happy-dom",
    environmentOptions: { happyDOM: { url: "http://localhost:5173/" } },
    include: ["src/**/*.test.ts"],
  },
});
