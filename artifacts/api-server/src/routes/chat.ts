import { Router, type IRouter } from "express";
import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { requireApiKey } from "../middlewares/apiKey";
import { generalChat, type ChatMessage } from "../lib/chatbot";
import { searchPhotos } from "../lib/search-service";
import { db, photosTable } from "@workspace/db";
import {
  buildPhotoTextForEmbedding,
  clipService,
  parsePhotoEditIntent,
} from "../lib/ai-service";
import { deleteManyFromR2 } from "../lib/r2";

const router: IRouter = Router();

type PendingDelete = {
  filters: { date: string | null; locationName: string | null };
  createdAtMs: number;
};
const pendingDeletesByUser = new Map<string, PendingDelete>();
const PENDING_DELETE_TTL_MS = 2 * 60 * 1000;

function isDeleteConfirmationText(text: string): boolean {
  return /(응|ㅇㅇ|그래|확인|좋아).*(다|전부|모두)?\s*(지워|삭제)/.test(text) ||
    /(다|전부|모두)\s*(지워|삭제)/.test(text);
}

function buildDeleteWhere(input: {
  userId: string;
  date: string | null;
  locationName: string | null;
}) {
  const conditions: any[] = [eq(photosTable.userId, input.userId)];

  if (input.locationName) {
    conditions.push(eq(photosTable.locationName, input.locationName));
  }

  if (input.date) {
    const start = new Date(`${input.date}T00:00:00.000Z`);
    const end = new Date(`${input.date}T23:59:59.999Z`);
    conditions.push(gte(photosTable.takenAt, start));
    conditions.push(lte(photosTable.takenAt, end));
  }

  return and(...conditions);
}

async function executeBatchDelete(params: {
  userId: string;
  date: string | null;
  locationName: string | null;
}): Promise<{ deleted: number }> {
  const baseWhere = buildDeleteWhere(params);
  const BATCH = 900;
  let deleted = 0;

  // 반복: (1) 대상 id+storageKey를 배치로 읽기 → (2) R2 삭제 → (3) DB 해당 id들만 삭제
  // 이렇게 하면 대량(>5000)에서도 R2 찌꺼기 없이 안전하게 제거된다.
  while (true) {
    const rows = await db
      .select({
        id: photosTable.id,
        storageKey: photosTable.storageKey,
      })
      .from(photosTable)
      .where(baseWhere)
      .limit(BATCH);

    if (rows.length === 0) break;

    await deleteManyFromR2(rows.map((r) => r.storageKey), { chunkSize: BATCH });

    const ids = rows.map((r) => r.id);
    await db
      .delete(photosTable)
      .where(and(eq(photosTable.userId, params.userId), inArray(photosTable.id, ids)));

    deleted += rows.length;
  }

  return { deleted };
}

router.post("/chat", requireApiKey, async (req, res): Promise<void> => {
  try {
    const { message, history, photoId } = req.body as {
      message?: string;
      history?: ChatMessage[];
      photoId?: string;
    };

    const rawUserId = req.headers["x-user-id"];
    const userId = Array.isArray(rawUserId) ? rawUserId[0] : rawUserId;

    if (!message || !message.trim()) {
      res.status(400).json({ error: "message is required" });
      return;
    }

    const trimmedMessage = message.trim();

    // ── 0) Batch delete intent (DELETE_BY_FILTER) ─────────────────────────────
    if (userId) {
      const confirmation = isDeleteConfirmationText(trimmedMessage);
      const pending = pendingDeletesByUser.get(userId);
      const isPendingValid =
        pending && Date.now() - pending.createdAtMs <= PENDING_DELETE_TTL_MS;

      if (pending && !isPendingValid) {
        pendingDeletesByUser.delete(userId);
      }

      if (confirmation && isPendingValid) {
        const result = await executeBatchDelete({
          userId,
          date: pending.filters.date,
          locationName: pending.filters.locationName,
        });
        pendingDeletesByUser.delete(userId);
        res.json({
          mode: "delete",
          reply:
            result.deleted > 0
              ? `${result.deleted}장의 사진을 삭제했어요.`
              : "조건에 맞는 사진이 더 이상 없어요.",
          deletedCount: result.deleted,
        });
        return;
      }

      // Not a confirmation: try to parse delete request
      let intentForDelete: any = null;
      try {
        intentForDelete = await parsePhotoEditIntent(trimmedMessage);
      } catch (err) {
        intentForDelete = null;
        console.warn("Failed to parse delete intent:", err);
      }

      if (intentForDelete && intentForDelete.action === "DELETE_BY_FILTER") {
        const where = buildDeleteWhere({
          userId,
          date: intentForDelete.filters.date,
          locationName: intentForDelete.filters.locationName,
        });

        const [countRow] = await db
          .select({ count: sql<number>`count(*)` })
          .from(photosTable)
          .where(where);

        const count = Number(countRow?.count ?? 0);
        if (count > 0) {
          pendingDeletesByUser.set(userId, {
            filters: intentForDelete.filters,
            createdAtMs: Date.now(),
          });
        } else {
          pendingDeletesByUser.delete(userId);
        }

        const dateLabel = intentForDelete.filters.date
          ? intentForDelete.filters.date
          : null;
        const locationLabel = intentForDelete.filters.locationName
          ? intentForDelete.filters.locationName
          : null;

        const labelParts = [
          dateLabel ? `${dateLabel}에 촬영된` : null,
          locationLabel ? `${locationLabel}에서 찍은` : null,
        ].filter(Boolean);

        const label = labelParts.length > 0 ? labelParts.join(" ") : "조건에 맞는";

        res.json({
          mode: "delete_confirm",
          reply:
            count > 0
              ? `${label} 사진이 총 ${count}장 있습니다. 정말로 모두 삭제할까요? (예: "응 다 지워줘")`
              : `${label} 사진이 0장이라 삭제할 게 없어요.`,
          intent: intentForDelete,
          count,
        });
        return;
      }
    }

    // ── 0) Photo metadata edit intent (UPDATE) ────────────────────────────────
    // If a photoId is provided, we try to parse "edit" commands first.
    // This prevents "태그 추가해줘" 같은 입력이 일반 대화로 흘러가는 걸 막는다.
    if (userId && photoId) {
      let intent;
      try {
        intent = await parsePhotoEditIntent(trimmedMessage);
      } catch (err) {
        intent = null;
        console.warn("Failed to parse photo edit intent:", err);
      }

      if (intent && intent.action === "UPDATE_METADATA") {
        const [photo] = await db
          .select({
            id: photosTable.id,
            userId: photosTable.userId,
            locationName: photosTable.locationName,
            searchKeywords: photosTable.searchKeywords,
            geminiAnalysis: photosTable.geminiAnalysis,
            clipEmbedding: photosTable.clipEmbedding,
          })
          .from(photosTable)
          .where(and(eq(photosTable.id, photoId), eq(photosTable.userId, userId)));

        if (!photo) {
          res.status(404).json({ error: "Photo not found" });
          return;
        }

        const currentKeywords = Array.isArray(photo.searchKeywords)
          ? (photo.searchKeywords as string[])
          : [];

        const currentAnalysis =
          (photo.geminiAnalysis as Record<string, unknown> | null) ?? null;
        const currentDescription =
          currentAnalysis && typeof currentAnalysis["description"] === "string"
            ? (currentAnalysis["description"] as string)
            : "";

        const setPatch: Record<string, unknown> = {};
        let nextKeywords = currentKeywords;
        let nextDescription = currentDescription;
        let nextLocation = (photo.locationName ?? "") as string;

        if (intent.targetField === "locationName") {
          const value = Array.isArray(intent.updateValue)
            ? intent.updateValue[0] ?? ""
            : intent.updateValue;
          nextLocation = value;
          setPatch["locationName"] = nextLocation;
        }

        if (intent.targetField === "searchKeywords") {
          const incoming = Array.isArray(intent.updateValue)
            ? intent.updateValue
            : [intent.updateValue];
          const cleanedIncoming = incoming
            .map((t) => (t ?? "").trim())
            .filter(Boolean);

          if (intent.mode === "APPEND") {
            const merged = [...currentKeywords, ...cleanedIncoming].filter(
              (k, i, arr) => k && arr.indexOf(k) === i,
            );
            nextKeywords = merged;
          } else {
            nextKeywords = cleanedIncoming;
          }

          setPatch["searchKeywords"] = nextKeywords;
        }

        if (intent.targetField === "description") {
          const value = Array.isArray(intent.updateValue)
            ? intent.updateValue.join(" ").trim()
            : intent.updateValue.trim();
          nextDescription = value;

          const updatedAnalysis = {
            ...(currentAnalysis ?? {}),
            description: nextDescription,
          };

          setPatch["geminiAnalysis"] = updatedAnalysis;
        }

        // ── Embedding sync rule ───────────────────────────────────────────────
        // Requirement: when description or tags change, regenerate CLIP text embedding
        const shouldResyncEmbedding =
          intent.targetField === "description" ||
          intent.targetField === "searchKeywords";

        if (shouldResyncEmbedding) {
          try {
            await clipService.ensureInitialized();
            const textForEmbedding = buildPhotoTextForEmbedding({
              description: nextDescription,
              searchKeywords: nextKeywords,
              locationName: nextLocation,
            });
            const newEmbedding = await clipService.getTextEmbedding(
              textForEmbedding,
            );
            if (newEmbedding) {
              setPatch["clipEmbedding"] = Array.from(newEmbedding);
            }
          } catch (err) {
            console.warn("Embedding resync failed:", err);
          }
        }

        setPatch["updatedAt"] = new Date();

        const [updated] = await db
          .update(photosTable)
          .set(setPatch as any)
          .where(and(eq(photosTable.id, photoId), eq(photosTable.userId, userId)))
          .returning({
            id: photosTable.id,
            locationName: photosTable.locationName,
            searchKeywords: photosTable.searchKeywords,
            geminiAnalysis: photosTable.geminiAnalysis,
            updatedAt: photosTable.updatedAt,
          });

        res.json({
          mode: "edit",
          reply:
            intent.targetField === "locationName"
              ? `위치를 "${nextLocation}"(으)로 수정했어요.`
              : intent.targetField === "searchKeywords"
                ? `태그를 업데이트했어요.`
                : `설명을 업데이트했어요.`,
          intent,
          photo: updated,
        });
        return;
      }
    }

    const looksLikePhotoSearch =
      /사진|이미지|찾아|보여|검색|photo|image|search/i.test(trimmedMessage);

    if (looksLikePhotoSearch && userId) {
      const searchResult = await searchPhotos({
        query: trimmedMessage,
        userId,
        limit: 10,
      });

      res.json({
        mode: "search",
        reply: searchResult.results.length
          ? `${searchResult.results.length}개의 관련 사진을 찾았어요.`
          : "관련 사진을 찾지 못했어요.",
        results: searchResult.results,
      });
      return;
    }

    const reply = await generalChat(trimmedMessage, history ?? []);
    res.json({
      mode: "chat",
      reply,
    });
  } catch (error) {
    console.error("Chat API raw error:", error);
    res.status(500).json({
      error:
        error instanceof Error
          ? error.message
          : "챗봇 응답 생성 중 오류가 발생했습니다.",
    });
  }
});

export default router;