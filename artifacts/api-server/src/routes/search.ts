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
        location: null,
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

    // 3a. Vector similarity search via pgvector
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
        -- [핵심] jsonb 배열 안에 intent.category가 포함되어 있는지 확인
        -- jsonb_build_array를 사용해 입력값을 jsonb 배열로 만들어 비교합니다.
        AND (
          $4::text IS NULL 
          OR search_keywords @> jsonb_build_array($4::text)
        )
        AND 1 - (clip_embedding <=> $1::vector) >= 0.12
      ORDER BY clip_embedding <=> $1::vector
      LIMIT $3`,
      [embeddingStr, userId, limit * 5, intent.category || null]
    );
    
    vectorResults = result.rows.map((r) => ({
      id: r.id,
      vectorScore: parseFloat(r.vector_score),
    }));
    logger.info({ count: vectorResults.length, filter: intent.category }, "[Search] 벡터 검색 완료");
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
    if (intent.location) {
      const locationPattern = `%${intent.location}%`;
      conditions.push(sql`${photosTable.locationName} ILIKE ${locationPattern}`);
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
      let textScore = 0;
      const keywords = Array.isArray(photo.searchKeywords) ? photo.searchKeywords as string[] : [];
      const analysis = photo.geminiAnalysis as Record<string, any> | null;
      
      // 이미지 내 텍스트를 따로 추출해서 길이를 체크할 준비를 합니다.
      const textInImage = typeof analysis?.["text_in_image"] === "string" ? analysis["text_in_image"] : "";
      
      const geminiTags: string[] = analysis
        ? [
            ...((analysis["tags"] as string[]) ?? []),
            typeof analysis["description"] === "string" ? analysis["description"] : "",
            textInImage, // 분석 데이터 활용
            typeof analysis["category"] === "string" ? analysis["category"] : "",
          ]
        : [];

      const locationText = typeof photo.locationName === "string" ? photo.locationName : "";
      const allText = [...keywords, ...geminiTags, locationText].join(" ").toLowerCase();

      // 키워드 매칭 점수 계산
      for (const kw of lowerKeywords) {
        if (allText.includes(kw)) textScore += 0.5;
      }

      // 사진의 실제 카테고리 확인 (DB 데이터)
      const photoCategory = (analysis?.["category"] as string) || "";
      
      // 1. 카테고리 보너스 (사용자 의도와 사진의 카테고리가 일치할 때)
      if (intent.category && photoCategory === intent.category) {
        textScore += 0.5;
      }
      textScore = Math.min(textScore, 1.0);

     
      const vectorScore = vectorScoreMap.get(photo.id) ?? 0;
      let finalScore: number;

      if (queryEmbedding) {
        const isTextRich = textInImage.length > 80;
        
        // [수정] 사용자의 의도가 '문서/캡처' 검색이거나 실제로 글자가 많은 사진일 때
        if (intent.category === "문서" || intent.category === "화면캡처" || isTextRich) {
          // 텍스트 매칭 점수 비중을 높임 (0.7)
          finalScore = vectorScore * 0.3 + textScore * 0.7;

          // 인물 검색 시 문서/영수증 감점 로직 (기존 유지)
          const isPeopleSearch = lowerKeywords.some(k => k.includes("친구") || k.includes("우리") || k.includes("사람"));
          const isDocumentOrCapture = photoCategory === "문서" || photoCategory === "화면캡처" || photoCategory === "기타" || allText.includes("영수증");

          if (isPeopleSearch && isDocumentOrCapture) {
            finalScore -= 0.4; 
          }
        } else {
          // [핵심 수정] 동물, 풍경 등 일반 사진 검색 시 CLIP(벡터) 비중을 대폭 상향 (0.7 -> 0.8)
          // 텍스트 보너스 점수가 낮더라도 벡터 점수가 좋으면 합격권에 들게 함
          finalScore = vectorScore * 0.8 + textScore * 0.2;
          
          // 추가: 카테고리까지 완벽히 일치한다면 소폭 가산점 (확정 사살)
          if (intent.category && (photo.searchKeywords as string[] || []).includes(intent.category)) {
            finalScore += 0.05;
          }
        }
      } else {
        finalScore = textScore;
      }
      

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
