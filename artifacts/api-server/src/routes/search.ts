import { Router, type IRouter } from "express";
import { sql, and, gte, lte, eq } from "drizzle-orm";
import { db, photosTable, pool } from "@workspace/db";
import { requireApiKey } from "../middlewares/apiKey";
import { requireUserId } from "../middlewares/userId";
import { clipService, parseSearchIntent } from "../lib/ai-service";
import { logger } from "../lib/logger";

const router: IRouter = Router();

// ─── POST /api/search ─────────────────────────────────────────────────────────
router.post(
  "/search",
  requireApiKey,
  requireUserId,
  async (req, res) => {
    const userId: string = (req as unknown as { userId: string }).userId;
    const { query, limit = 20 } = req.body as { query?: string; limit?: number };

    if (!query || typeof query !== "string" || query.trim().length === 0) {
      res.status(400).json({ error: "query is required" });
      return;
    }

    const trimmedQuery = query.trim();
    logger.info({ query: trimmedQuery, userId }, "[Search] 검색 시작");

    // ── Step 1: Parse query intent with Gemini ─────────────────────────────
    let intent;
    try {
      intent = await parseSearchIntent(trimmedQuery);
      logger.info({ intent }, "[Search] 의도 파싱 완료");
    } catch (err) {
      logger.warn({ err }, "[Search] 의도 파싱 실패 — 기본값 사용");
      intent = {
        startDate: null,
        endDate: null,
        keywords: [trimmedQuery],
        category: null,
        searchVectorRequired: true,
      };
    }

    // ── Step 2: Get CLIP text embedding for vector search ──────────────────
    let queryEmbedding: Float32Array | null = null;
    if (intent.searchVectorRequired) {
      try {
        await clipService.ensureInitialized();
        // Use Gemini-translated English clipQuery for better CLIP embedding quality
        const clipQuery = intent.clipQuery ?? `a photo of ${intent.keywords.join(", ")}`;
        queryEmbedding = await clipService.getTextEmbedding(clipQuery);
        logger.info({ clipQuery, hasEmbedding: !!queryEmbedding }, "[Search] CLIP 텍스트 임베딩 완료");
      } catch (err) {
        logger.warn({ err }, "[Search] CLIP 임베딩 실패 — 벡터 검색 스킵");
      }
    }

    // ── Step 3: Build hybrid search ────────────────────────────────────────

    // 3a. Vector similarity search via pgvector (use pool.query for raw SQL)
    let vectorResults: Array<{ id: string; vectorScore: number }> = [];
    if (queryEmbedding) {
      const embeddingStr = `[${Array.from(queryEmbedding).join(",")}]`;
      try {
        const result = await pool.query<{ id: string; vector_score: string }>(
          `SELECT
            id,
            1 - (clip_embedding <=> $1::vector) AS vector_score
          FROM photos
          WHERE user_id = $2::uuid
            AND clip_embedding IS NOT NULL
            AND 1 - (clip_embedding <=> $1::vector) >= 0.18
          ORDER BY clip_embedding <=> $1::vector
          LIMIT $3`,
          [embeddingStr, userId, limit * 3],
        );
        vectorResults = result.rows.map((r) => ({
          id: r.id,
          vectorScore: parseFloat(r.vector_score),
        }));
        logger.info({ count: vectorResults.length }, "[Search] 벡터 검색 완료");
      } catch (err) {
        logger.warn({ err }, "[Search] 벡터 검색 실패");
      }
    }

    // 3b. Text + filter search using Drizzle
    const conditions = [eq(photosTable.userId, userId)];

    if (intent.startDate) {
      conditions.push(gte(photosTable.takenAt, new Date(intent.startDate)));
    }
    if (intent.endDate) {
      // end of day
      const endOfDay = new Date(intent.endDate);
      endOfDay.setHours(23, 59, 59, 999);
      conditions.push(lte(photosTable.takenAt, endOfDay));
    }

    const textRows = await db
      .select({
        id: photosTable.id,
        storageUrl: photosTable.storageUrl,
        thumbnailUrl: photosTable.thumbnailUrl,
        takenAt: photosTable.takenAt,
        geminiAnalysis: photosTable.geminiAnalysis,
        searchKeywords: photosTable.searchKeywords,
        locationName: photosTable.locationName,
        latitude: photosTable.latitude,
        longitude: photosTable.longitude,
        createdAt: photosTable.createdAt,
      })
      .from(photosTable)
      .where(and(...conditions))
      .limit(500);

    // ── Step 4: Score and merge results ───────────────────────────────────
    const vectorScoreMap = new Map(vectorResults.map((r) => [r.id, r.vectorScore]));
    const lowerKeywords = intent.keywords.map((k) => k.toLowerCase());

    const scored = textRows.map((photo) => {
      // Text match score
      let textScore = 0;
      const keywords = Array.isArray(photo.searchKeywords) ? photo.searchKeywords as string[] : [];
      const analysis = photo.geminiAnalysis as Record<string, unknown> | null;
      const geminiTags: string[] = analysis
        ? [
            ...((analysis["tags"] as string[]) ?? []),
            typeof analysis["description"] === "string" ? analysis["description"] : "",
            typeof analysis["text_in_image"] === "string" ? analysis["text_in_image"] : "",
            typeof analysis["category"] === "string" ? analysis["category"] : "",
          ]
        : [];

      const allText = [...keywords, ...geminiTags].join(" ").toLowerCase();

      for (const kw of lowerKeywords) {
        if (allText.includes(kw)) textScore += 0.5;
      }

      // Category match bonus
      if (intent.category && allText.includes(intent.category.toLowerCase())) {
        textScore += 0.2;
      }

      textScore = Math.min(textScore, 1.0);

      // Combine vector + text scores
      const vectorScore = vectorScoreMap.get(photo.id) ?? 0;
      const finalScore = queryEmbedding
        ? vectorScore * 0.7 + textScore * 0.3
        : textScore;

      return { ...photo, similarity: Math.round(finalScore * 1000) / 1000 };
    });

    // For photos in vector results but not in textRows, add them
    const textIds = new Set(textRows.map((r) => r.id));
    const missingVectorIds = vectorResults
      .filter((r) => !textIds.has(r.id))
      .map((r) => r.id);

    if (missingVectorIds.length > 0) {
      const extraRows = await db
        .select({
          id: photosTable.id,
          storageUrl: photosTable.storageUrl,
          thumbnailUrl: photosTable.thumbnailUrl,
          takenAt: photosTable.takenAt,
          geminiAnalysis: photosTable.geminiAnalysis,
          searchKeywords: photosTable.searchKeywords,
          locationName: photosTable.locationName,
          latitude: photosTable.latitude,
          longitude: photosTable.longitude,
          createdAt: photosTable.createdAt,
        })
        .from(photosTable)
        .where(
          and(
            eq(photosTable.userId, userId),
            sql`id = ANY(${sql.raw(`ARRAY['${missingVectorIds.join("','")}']::uuid[]`)})`,
          ),
        );

      for (const photo of extraRows) {
        const vectorScore = vectorScoreMap.get(photo.id) ?? 0;
        scored.push({ ...photo, similarity: Math.round(vectorScore * 0.7 * 1000) / 1000 });
      }
    }

    // Sort by similarity desc, apply minimum threshold, take top N
    scored.sort((a, b) => b.similarity - a.similarity);
    const MIN_SCORE = queryEmbedding ? 0.22 : 0.05;
    const results = scored.filter((p) => p.similarity >= MIN_SCORE).slice(0, limit);

    logger.info(
      { resultCount: results.length, intent },
      "[Search] 검색 완료",
    );

    res.json({
      query: trimmedQuery,
      intent,
      results,
    });
  },
);

export default router;
