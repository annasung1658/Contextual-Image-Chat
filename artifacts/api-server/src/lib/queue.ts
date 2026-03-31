import { Queue, Worker, type Job } from "bullmq";
import IORedis from "ioredis";
import { db, photosTable, analysisQueueTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { logger } from "./logger";

function requireEnv(key: string): string {
  const val = process.env[key];
  if (!val) throw new Error(`Missing required environment variable: ${key}`);
  return val;
}

let _connection: IORedis | null = null;

export function getRedisConnection(): IORedis {
  if (!_connection) {
    const redisUrl = requireEnv("REDIS_URL");
    _connection = new IORedis(redisUrl, {
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
      lazyConnect: false,
    });
    _connection.on("error", (err) => {
      logger.error({ err }, "Redis connection error");
    });
    _connection.on("connect", () => {
      logger.info("Redis connected");
    });
  }
  return _connection;
}

export const QUEUE_NAME = "photo-analysis";

export interface PhotoAnalysisJobData {
  photoId: string;
  userId: string;
  queueRecordId: string;
}

let _photoQueue: Queue<PhotoAnalysisJobData> | null = null;

export function getPhotoQueue(): Queue<PhotoAnalysisJobData> {
  if (!_photoQueue) {
    _photoQueue = new Queue<PhotoAnalysisJobData>(QUEUE_NAME, {
      connection: getRedisConnection(),
      defaultJobOptions: {
        attempts: 3,
        backoff: {
          type: "exponential",
          delay: 5000,
        },
        removeOnComplete: { count: 100 },
        removeOnFail: { count: 50 },
      },
    });
  }
  return _photoQueue;
}

export async function enqueuePhotoAnalysis(
  photoId: string,
  userId: string,
  queueRecordId: string,
  priority = 0,
): Promise<string> {
  const queue = getPhotoQueue();
  const job = await queue.add(
    "analyze",
    { photoId, userId, queueRecordId },
    { priority },
  );

  await db
    .update(analysisQueueTable)
    .set({ bullmqJobId: job.id ?? null })
    .where(eq(analysisQueueTable.id, queueRecordId));

  logger.info({ photoId, jobId: job.id, queueRecordId }, "Photo analysis enqueued");
  return job.id ?? "";
}

export function startPhotoWorker(): Worker<PhotoAnalysisJobData> {
  const worker = new Worker<PhotoAnalysisJobData>(
    QUEUE_NAME,
    async (job: Job<PhotoAnalysisJobData>) => {
      const { photoId, queueRecordId } = job.data;

      await db
        .update(analysisQueueTable)
        .set({ status: "processing", startedAt: new Date() })
        .where(eq(analysisQueueTable.id, queueRecordId));

      logger.info({ photoId, jobId: job.id }, "Starting photo analysis job");

      await processPhotoAnalysis(job);

      await db
        .update(analysisQueueTable)
        .set({ status: "completed", completedAt: new Date() })
        .where(eq(analysisQueueTable.id, queueRecordId));

      logger.info({ photoId, jobId: job.id }, "Photo analysis completed");
    },
    {
      connection: getRedisConnection(),
      concurrency: 3,
    },
  );

  worker.on("failed", async (job, err) => {
    if (!job) return;
    const { queueRecordId } = job.data;

    await db
      .update(analysisQueueTable)
      .set({
        status: job.attemptsMade >= (job.opts.attempts ?? 3) ? "failed" : "pending",
        lastError: err instanceof Error ? err.message : String(err),
        lastErrorAt: new Date(),
        attemptCount: job.attemptsMade,
      })
      .where(eq(analysisQueueTable.id, queueRecordId));

    logger.error(
      { jobId: job.id, photoId: job.data.photoId, err },
      "Photo analysis job failed",
    );
  });

  logger.info("Photo analysis worker started");
  return worker;
}

async function processPhotoAnalysis(
  job: Job<PhotoAnalysisJobData>,
): Promise<void> {
  const { photoId, queueRecordId } = job.data;

  await job.updateProgress(10);

  const [photo] = await db
    .select()
    .from(photosTable)
    .where(eq(photosTable.id, photoId));

  if (!photo) {
    throw new Error(`Photo not found: ${photoId}`);
  }

  await db
    .update(analysisQueueTable)
    .set({
      stepsCompleted: { exif_extracted: true },
    })
    .where(eq(analysisQueueTable.id, queueRecordId));

  await job.updateProgress(30);

  logger.info({ photoId }, "EXIF step completed (already extracted at upload)");

  await job.updateProgress(60);

  logger.info(
    { photoId },
    "CLIP embedding step placeholder — implement with CLIP model",
  );

  await db
    .update(analysisQueueTable)
    .set({
      stepsCompleted: { exif_extracted: true, clip_embedded: false, gemini_analyzed: false },
    })
    .where(eq(analysisQueueTable.id, queueRecordId));

  await job.updateProgress(100);
}
