export type ChatMessage = {
  role: "user" | "model";
  content: string;
};

function requireEnv(key: string): string {
  const value = process.env[key];
  if (!value) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
}

export async function generalChat(
  message: string,
  history: ChatMessage[] = [],
): Promise<string> {
  const apiKey = requireEnv("GEMINI_API_KEY");

  const systemPrompt = `
당신은 사진 검색 앱의 어시스턴트입니다.
사용자의 질문에 짧고 정확하게 답변하세요.
사진, 검색, 갤러리, 추억 회상과 관련된 대화에 친절하게 응답하세요.
`.trim();

  const contents = [
    {
      role: "user",
      parts: [{ text: systemPrompt }],
    },
    ...history.map((m) => ({
      role: m.role,
      parts: [{ text: m.content }],
    })),
    {
      role: "user",
      parts: [{ text: message }],
    },
  ];

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ contents }),
    },
  );

  const rawText = await response.text();

  let data: any;
  try {
    data = JSON.parse(rawText);
  } catch {
    throw new Error(`Gemini returned non-JSON response: ${rawText}`);
  }

  if (!response.ok) {
    const status = response.status;

    if (status === 429) {
      throw new Error("Gemini 사용량 한도를 초과했습니다. 잠시 후 다시 시도하거나 API 키/쿼터를 확인하세요.");
    }

    if (status === 503) {
      throw new Error("Gemini 서버가 현재 혼잡합니다. 잠시 후 다시 시도해주세요.");
    }

    throw new Error(`Gemini API error: ${status} ${JSON.stringify(data)}`);
  }

  const text =
    data?.candidates?.[0]?.content?.parts
      ?.map((part: { text?: string }) => part.text ?? "")
      .join("") ?? "";

  if (!text) {
    throw new Error("Gemini returned no text");
  }

  return text;
}