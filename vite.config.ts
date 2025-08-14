import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  base: "/cashflow-chat_forked/", // リポジトリ名に合わせて変更
  build: { outDir: "docs" },
});
