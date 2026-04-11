import React, { useMemo, useRef, useState } from "react";
import {
  View,
  Text,
  Pressable,
  TextInput,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
  Platform,
} from "react-native";

type ChatMessage = {
  role: "user" | "assistant";
  content: string;
};

type SearchPhoto = {
  id: string;
  storageUrl: string;
  thumbnailUrl?: string | null;
  takenAt?: string | null;
  createdAt?: string | null;
  similarity?: number;
  searchKeywords?: string[];
  geminiAnalysis?: {
    category?: string;
    description?: string;
    tags?: string[];
    text_in_image?: string | null;
    language_detected?: string | null;
  } | null;
};

type ChatResponse = {
  mode?: "chat" | "search";
  reply?: string;
  results?: SearchPhoto[];
  error?: string;
};

type Props = {
  apiBaseUrl: string;
  apiKey: string;
  userId: string;
  onSearchResults?: (results: SearchPhoto[]) => void;
};

export default function ChatWidget({
  apiBaseUrl,
  apiKey,
  userId,
  onSearchResults,
}: Props) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);

  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      role: "assistant",
      content: "안녕하세요. 사진 검색을 도와드릴게요.",
    },
  ]);

  const scrollRef = useRef<ScrollView | null>(null);

  const canSend = useMemo(() => input.trim().length > 0 && !loading, [input, loading]);

  const sendMessage = async () => {
    const trimmed = input.trim();
    if (!trimmed || loading) return;

    const nextUserMessage: ChatMessage = {
      role: "user",
      content: trimmed,
    };

    const nextHistory = messages.map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      content: m.content,
    }));

    setMessages((prev) => [...prev, nextUserMessage]);
    setInput("");
    setLoading(true);

    try {
      const response = await fetch(`${apiBaseUrl}/api/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey,
          "x-user-id": userId,
        },
        body: JSON.stringify({
          message: trimmed,
          history: nextHistory,
        }),
      });

      const data: ChatResponse = await response.json();

      if (!response.ok) {
        throw new Error(data?.error || "챗봇 요청에 실패했습니다.");
      }

      const replyText =
        typeof data.reply === "string" && data.reply.trim().length > 0
          ? data.reply
          : "응답을 받지 못했습니다.";

      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          content: replyText,
        },
      ]);

      if (data.mode === "search" && Array.isArray(data.results)) {
        onSearchResults?.(data.results);
      }

      setTimeout(() => {
        scrollRef.current?.scrollToEnd({ animated: true });
      }, 50);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "알 수 없는 오류가 발생했습니다.";

      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          content: `오류: ${message}`,
        },
      ]);
    } finally {
      setLoading(false);
      setTimeout(() => {
        scrollRef.current?.scrollToEnd({ animated: true });
      }, 50);
    }
  };

  return (
    <>
      {!open && (
        <Pressable style={styles.fab} onPress={() => setOpen(true)}>
          <Text style={styles.fabText}>💬</Text>
        </Pressable>
      )}

      {open && (
        <View style={styles.wrapper}>
          <View style={styles.header}>
            <Text style={styles.headerTitle}>사진 검색 챗봇</Text>
            <Pressable onPress={() => setOpen(false)} style={styles.closeButton}>
              <Text style={styles.closeButtonText}>✕</Text>
            </Pressable>
          </View>

          <ScrollView
            ref={scrollRef}
            style={styles.messageArea}
            contentContainerStyle={styles.messageAreaContent}
            onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: true })}
          >
            {messages.map((msg, index) => {
              const isUser = msg.role === "user";

              return (
                <View
                  key={`${msg.role}-${index}`}
                  style={[
                    styles.messageRow,
                    isUser ? styles.messageRowRight : styles.messageRowLeft,
                  ]}
                >
                  <View
                    style={[
                      styles.bubble,
                      isUser ? styles.userBubble : styles.botBubble,
                    ]}
                  >
                    <Text
                      style={[
                        styles.bubbleText,
                        isUser ? styles.userBubbleText : styles.botBubbleText,
                      ]}
                    >
                      {msg.content}
                    </Text>
                  </View>
                </View>
              );
            })}

            {loading && (
              <View style={[styles.messageRow, styles.messageRowLeft]}>
                <View style={[styles.bubble, styles.botBubble, styles.loadingBubble]}>
                  <ActivityIndicator size="small" />
                </View>
              </View>
            )}
          </ScrollView>

          <View style={styles.inputRow}>
            <TextInput
              value={input}
              onChangeText={setInput}
              placeholder="예: 바다 사진 찾아줘"
              style={styles.input}
              multiline
              maxLength={300}
              editable={!loading}
              onSubmitEditing={() => {
                if (Platform.OS !== "web") sendMessage();
              }}
            />
            <Pressable
              onPress={sendMessage}
              style={[styles.sendButton, !canSend && styles.sendButtonDisabled]}
              disabled={!canSend}
            >
              <Text style={styles.sendButtonText}>전송</Text>
            </Pressable>
          </View>
        </View>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  fab: {
    position: "fixed" as any,
    right: 24,
    bottom: 24,
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: "#6C63FF",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000",
    shadowOpacity: 0.2,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 8,
    zIndex: 9999,
  },
  fabText: {
    fontSize: 28,
    color: "#fff",
  },
  wrapper: {
    position: "fixed" as any,
    right: 24,
    bottom: 24,
    width: 360,
    height: 520,
    backgroundColor: "#fff",
    borderRadius: 20,
    overflow: "hidden",
    shadowColor: "#000",
    shadowOpacity: 0.22,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 8 },
    elevation: 12,
    zIndex: 9999,
    borderWidth: 1,
    borderColor: "#e9e9ef",
  },
  header: {
    height: 58,
    backgroundColor: "#6C63FF",
    paddingHorizontal: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  headerTitle: {
    color: "#fff",
    fontSize: 17,
    fontWeight: "700",
  },
  closeButton: {
    width: 30,
    height: 30,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 15,
    backgroundColor: "rgba(255,255,255,0.18)",
  },
  closeButtonText: {
    color: "#fff",
    fontSize: 15,
    fontWeight: "700",
  },
  messageArea: {
    flex: 1,
    backgroundColor: "#f8f8fc",
  },
  messageAreaContent: {
    padding: 12,
    gap: 10,
  },
  messageRow: {
    flexDirection: "row",
  },
  messageRowLeft: {
    justifyContent: "flex-start",
  },
  messageRowRight: {
    justifyContent: "flex-end",
  },
  bubble: {
    maxWidth: "82%",
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 16,
  },
  botBubble: {
    backgroundColor: "#ececf3",
    borderTopLeftRadius: 6,
  },
  userBubble: {
    backgroundColor: "#6C63FF",
    borderTopRightRadius: 6,
  },
  bubbleText: {
    fontSize: 14,
    lineHeight: 20,
  },
  botBubbleText: {
    color: "#1e1e24",
  },
  userBubbleText: {
    color: "#fff",
  },
  loadingBubble: {
    minWidth: 56,
    alignItems: "center",
  },
  inputRow: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 8,
    padding: 12,
    borderTopWidth: 1,
    borderTopColor: "#ececf3",
    backgroundColor: "#fff",
  },
  input: {
    flex: 1,
    minHeight: 42,
    maxHeight: 100,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#d9d9e3",
    backgroundColor: "#fff",
    fontSize: 14,
  },
  sendButton: {
    height: 42,
    paddingHorizontal: 14,
    borderRadius: 12,
    backgroundColor: "#6C63FF",
    alignItems: "center",
    justifyContent: "center",
  },
  sendButtonDisabled: {
    backgroundColor: "#b9b7ef",
  },
  sendButtonText: {
    color: "#fff",
    fontWeight: "700",
    fontSize: 14,
  },
});