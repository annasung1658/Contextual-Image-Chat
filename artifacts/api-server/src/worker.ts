import "dotenv/config";
import { startPhotoWorker } from "./lib/queue";

console.log("Starting photo worker...");
startPhotoWorker();