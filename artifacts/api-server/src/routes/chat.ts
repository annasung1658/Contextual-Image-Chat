import { Router, type IRouter } from "express";
import { requireApiKey } from "../middlewares/apiKey";
import { generalChat, type ChatMessage } from "../lib/chatbot";
import { searchPhotos } from "../lib/search-service";

const router: IRouter = Router();

router.post("/chat", requireApiKey, async (req, res): Promise<void> => {
  try {
    const { message, history } = req.body as {
      message?: string;
      history?: ChatMessage[];
    };

    const rawUserId = req.headers["x-user-id"];
    const userId = Array.isArray(rawUserId) ? rawUserId[0] : rawUserId;

    if (!message || !message.trim()) {
      res.status(400).json({ error: "message is required" });
      return;
    }

    const trimmedMessage = message.trim();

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