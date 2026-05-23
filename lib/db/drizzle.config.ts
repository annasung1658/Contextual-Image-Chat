import { defineConfig } from "drizzle-kit";
import path from "path";

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL, ensure the database is provisioned");
}

export default defineConfig({
  // path.resolve와 정규식을 섞어서 더 확실하게 경로를 잡습니다.
  schema: "./src/schema/index.ts", 
  out: "./drizzle", // 이 줄이 없다면 추가해 주세요!
  dialect: "postgresql",
  dbCredentials: {
    url: process.env.DATABASE_URL,
  },
});