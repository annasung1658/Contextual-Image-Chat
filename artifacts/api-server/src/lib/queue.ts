import { Queue, Worker, type Job } from "bullmq";
import IORedis from "ioredis";
import { db, photosTable, analysisQueueTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { logger } from "./logger";
import { downloadFromR2 } from "./r2";
import {
  clipService,
  geminiService,
  evaluateGeminiRouting,
  type ClassificationResult,
} from "./ai-service";

// ─── Env helpers ──────────────────────────────────────────────────────────────
function requireEnv(key: string): string {
  const val = process.env[key];
  if (!val) throw new Error(`Missing required environment variable: ${key}`);
  return val;
}

// ─── Redis connection (shared) ────────────────────────────────────────────────
let _connection: IORedis | null = null;

export function getRedisConnection(): IORedis {
  if (!_connection) {
    const redisUrl = requireEnv("REDIS_URL");
    _connection = new IORedis(redisUrl, {
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
      lazyConnect: false,
    });
    _connection.on("error", (err) => logger.error({ err }, "Redis error"));
    _connection.on("connect", () => logger.info("Redis connected"));
  }
  return _connection;
}

// ─── Queue ────────────────────────────────────────────────────────────────────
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
        backoff: { type: "exponential", delay: 5000 },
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

  logger.info(
    { photoId, jobId: job.id, queueRecordId },
    "Photo analysis enqueued",
  );
  return job.id ?? "";
}

// ─── Worker ───────────────────────────────────────────────────────────────────
export function startPhotoWorker(): Worker<PhotoAnalysisJobData> {
  const concurrency = parseInt(
    process.env["WORKER_CONCURRENCY"] ?? "1",
    10,
  );

  const worker = new Worker<PhotoAnalysisJobData>(
    QUEUE_NAME,
    async (job: Job<PhotoAnalysisJobData>) => {
      const { photoId, queueRecordId } = job.data;

      await db
        .update(analysisQueueTable)
        .set({ status: "processing", startedAt: new Date() })
        .where(eq(analysisQueueTable.id, queueRecordId));

      logger.info({ photoId, jobId: job.id, attempt: job.attemptsMade + 1 }, "Analysis job started");

      await processPhotoAnalysis(job);

      await db
        .update(analysisQueueTable)
        .set({ status: "completed", completedAt: new Date() })
        .where(eq(analysisQueueTable.id, queueRecordId));

      logger.info({ photoId, jobId: job.id }, "Analysis job completed");
    },
    {
      connection: getRedisConnection(),
      concurrency,
    },
  );

  worker.on("failed", async (job, err) => {
    if (!job) return;
    const { queueRecordId, photoId } = job.data;
    const isFinal = job.attemptsMade >= (job.opts.attempts ?? 3);

    await db
      .update(analysisQueueTable)
      .set({
        status: isFinal ? "failed" : "pending",
        lastError: err instanceof Error ? err.message : String(err),
        lastErrorAt: new Date(),
        attemptCount: job.attemptsMade,
      })
      .where(eq(analysisQueueTable.id, queueRecordId));

    logger.error(
      { jobId: job.id, photoId, attempt: job.attemptsMade, isFinal, err },
      "Analysis job failed",
    );
  });

  logger.info({ concurrency }, "Photo analysis worker started");
  return worker;
}

// ─── Core pipeline ────────────────────────────────────────────────────────────
async function processPhotoAnalysis(
  job: Job<PhotoAnalysisJobData>,
): Promise<void> {
  const { photoId, queueRecordId } = job.data;

  // ── 0. Load photo record ───────────────────────────────────────────────────
  await job.updateProgress(5);
  const [photo] = await db
    .select()
    .from(photosTable)
    .where(eq(photosTable.id, photoId));

  if (!photo) throw new Error(`Photo not found in DB: ${photoId}`);

  const [queueRecord] = await db
    .select()
    .from(analysisQueueTable)
    .where(eq(analysisQueueTable.id, queueRecordId));

  const options = (queueRecord?.options ?? {}) as Record<string, unknown>;
  // Support both camelCase (skipGemini) and snake_case (skip_gemini) for compatibility
  const skipGemini = Boolean(options["skipGemini"] ?? options["skip_gemini"]);

  logger.info(
    { photoId, storageKey: photo.storageKey, skipGemini },
    "[Step 0] Photo record loaded",
  );

  // ── 1. EXIF (already done at upload) ──────────────────────────────────────
  await db
    .update(analysisQueueTable)
    .set({
      stepsCompleted: { exifExtracted: true, clipEmbedded: false, geminiAnalyzed: false },
    })
    .where(eq(analysisQueueTable.id, queueRecordId));

  logger.info(
    { photoId, takenAtSource: photo.takenAtSource },
    "[Step 1] EXIF already extracted at upload — skipping",
  );

  // ── 2. Download image from R2 ──────────────────────────────────────────────
  await job.updateProgress(15);
  logger.info({ photoId, key: photo.storageKey }, "[Step 2] Downloading image from R2");

  const imageBuffer = await downloadFromR2(photo.storageKey);
  const mimeType = photo.mimeType ?? "image/jpeg";

  logger.info(
    { photoId, bytes: imageBuffer.length, mimeType },
    "[Step 2] Image downloaded",
  );

  // ── 3. CLIP embedding + classification ────────────────────────────────────
  await job.updateProgress(30);
  logger.info({ photoId }, "[Step 3] Initializing CLIP model");

  let clipEmbedding: Float32Array | null = null;
  let classification: ClassificationResult | null = null;

  try {
    await clipService.ensureInitialized();

    if (clipService.isAvailable) {
      logger.info({ photoId }, "[Step 3] Generating 512-dim CLIP embedding");
      clipEmbedding = await clipService.getEmbedding(imageBuffer);

      logger.info({ photoId }, "[Step 3] Running CLIP classification");
      classification = await clipService.classify(clipEmbedding);

      // Persist embedding to DB
      await db
        .update(photosTable)
        .set({ clipEmbedding: Array.from(clipEmbedding) })
        .where(eq(photosTable.id, photoId));

      await db
        .update(analysisQueueTable)
        .set({
          stepsCompleted: { exifExtracted: true, clipEmbedded: true, geminiAnalyzed: false },
        })
        .where(eq(analysisQueueTable.id, queueRecordId));

      logger.info(
        {
          photoId,
          topCategory: classification?.topCategory,
          topScore: classification?.topScore?.toFixed(3),
          secondScore: classification?.secondScore?.toFixed(3),
        },
        "[Step 3] CLIP embedding stored and classification complete",
      );
    } else {
      logger.warn({ photoId }, "[Step 3] CLIP model not available — skipping embedding");
    }
  } catch (err) {
    logger.warn({ err, photoId }, "[Step 3] CLIP step failed — continuing without embedding");
  }

  // ── 4. Smart Gemini routing ────────────────────────────────────────────────
  await job.updateProgress(60);

  const routingDecision = evaluateGeminiRouting(classification, skipGemini);

  logger.info(
    {
      photoId,
      shouldCallGemini: routingDecision.shouldCall,
      reason: routingDecision.reason,
      topCategory: classification?.topCategory ?? "N/A",
      topScore: classification?.topScore?.toFixed(3) ?? "N/A",
    },
    "[Step 4] Gemini routing decision",
  );

  if (routingDecision.shouldCall) {
    try {
      logger.info({ photoId, mimeType }, "[Step 4] Calling Gemini 1.5 Flash");
      const geminiResult = await geminiService.analyzeImage(imageBuffer, mimeType);

      // Build merged search keywords from Gemini + CLIP
      const keywords = [
        ...geminiResult.tags,
        geminiResult.category,
        ...(classification?.topCategory ? [classification.topCategory] : []),
      ].filter((k, i, arr) => k && arr.indexOf(k) === i);

      await db
        .update(photosTable)
        .set({
          geminiAnalysis: geminiResult,
          searchKeywords: keywords,
        })
        .where(eq(photosTable.id, photoId));

      await db
        .update(analysisQueueTable)
        .set({
          stepsCompleted: { exifExtracted: true, clipEmbedded: clipEmbedding !== null, geminiAnalyzed: true },
        })
        .where(eq(analysisQueueTable.id, queueRecordId));

      logger.info(
        {
          photoId,
          category: geminiResult.category,
          tagsCount: geminiResult.tags.length,
          hasOcrText: geminiResult.text_in_image !== null,
          language: geminiResult.language_detected,
        },
        "[Step 4] Gemini analysis stored",
      );
    } catch (err) {
      logger.warn({ err, photoId }, "[Step 4] Gemini analysis failed — partial result saved");
    }
  } else {
    // Gemini skipped: derive keywords purely from CLIP
    if (classification) {
      const keywords = [classification.topCategory];
      await db
        .update(photosTable)
        .set({ searchKeywords: keywords })
        .where(eq(photosTable.id, photoId));

      logger.info(
        { photoId, keywords, reason: routingDecision.reason },
        "[Step 4] Gemini skipped — CLIP keywords saved",
      );
    }
  }

  await job.updateProgress(100);
}
