import { sql, and, gte, lte, eq } from "drizzle-orm";
import { db, photosTable, pool } from "@workspace/db";
import { clipService, parseSearchIntent } from "./ai-service";
import { logger } from "./logger";

export async function searchPhotos(input: {
  query: string;
  userId: string;
  limit?: number;
}) {
  const { query, userId, limit = 20 } = input;

  const trimmedQuery = query.trim();
  logger.info({ query: trimmedQuery, userId }, "[Search] 검색 시작");

  let intent: {
    startDate: string | null;
    endDate: string | null;
    keywords: string[];
    category: string | null;
    searchVectorRequired: boolean;
    clipQuery?: string;
  };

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

  let queryEmbedding: Float32Array | null = null;

  if (intent.searchVectorRequired) {
    try {
      await clipService.ensureInitialized();
      const clipQuery =
        intent.clipQuery ?? `a photo of ${intent.keywords.join(", ")}`;
      queryEmbedding = await clipService.getTextEmbedding(clipQuery);
      logger.info(
        { clipQuery, hasEmbedding: !!queryEmbedding },
        "[Search] CLIP 텍스트 임베딩 완료",
      );
    } catch (err) {
      logger.warn({ err }, "[Search] CLIP 임베딩 실패 — 벡터 검색 스킵");
    }
  }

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

  const conditions = [eq(photosTable.userId, userId)];

  if (intent.startDate) {
    conditions.push(gte(photosTable.takenAt, new Date(intent.startDate)));
  }

  if (intent.endDate) {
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

  const vectorScoreMap = new Map(vectorResults.map((r) => [r.id, r.vectorScore]));
  const lowerKeywords = intent.keywords.map((k) => k.toLowerCase());

  const scored = textRows.map((photo) => {
    let textScore = 0;

    const keywords = Array.isArray(photo.searchKeywords)
      ? (photo.searchKeywords as string[])
      : [];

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

    if (intent.category && allText.includes(intent.category.toLowerCase())) {
      textScore += 0.2;
    }

    textScore = Math.min(textScore, 1.0);

    const vectorScore = vectorScoreMap.get(photo.id) ?? 0;
    const finalScore = queryEmbedding
      ? vectorScore * 0.7 + textScore * 0.3
      : textScore;

    return {
      ...photo,
      similarity: Math.round(finalScore * 1000) / 1000,
    };
  });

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
      scored.push({
        ...photo,
        similarity: Math.round(vectorScore * 0.7 * 1000) / 1000,
      });
    }
  }

  scored.sort((a, b) => b.similarity - a.similarity);
  const minScore = queryEmbedding ? 0.22 : 0.05;
  const results = scored.filter((p) => p.similarity >= minScore).slice(0, limit);

  logger.info({ resultCount: results.length, intent }, "[Search] 검색 완료");

  return {
    query: trimmedQuery,
    intent,
    results,
  };
}