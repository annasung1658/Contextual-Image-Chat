import { fileURLToPath } from 'url';
import dotenv from "dotenv";
import path from "path";
import fs from "fs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// 1. 현재 파일 기준 상위 상위...로 올라가며 .env 위치 계산
const envPath = path.resolve(__dirname, "../../../.env"); 

// 2. 파일이 존재하는지 확인 로그 (디버깅용)
if (fs.existsSync(envPath)) {
  dotenv.config({ path: envPath });
  console.log("✅ .env file loaded from:", envPath);
} else {
  // 도커 컨테이너는 환경변수를 주입받으므로 파일이 없어도 에러가 아닐 수 있음
  console.log("ℹ️ .env file not found, using system environment variables.");
  dotenv.config(); 
}

import app from "./app";
import { logger } from "./lib/logger";
import { startPhotoWorker } from "./lib/queue";


const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

const worker = startPhotoWorker();

process.on("SIGTERM", async () => {
  logger.info("SIGTERM received, shutting down gracefully");
  await worker.close();
  process.exit(0);
});

process.on("SIGINT", async () => {
  logger.info("SIGINT received, shutting down gracefully");
  await worker.close();
  process.exit(0);
});

app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");
});