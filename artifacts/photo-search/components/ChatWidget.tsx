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
  mode?: "chat" | "search" | "edit" | "delete_confirm" | "delete";
  reply?: string;
  results?: SearchPhoto[];
  count?: number;
  deletedCount?: number;
  error?: string;
};

export interface ChatWidgetProps {
  apiBaseUrl: string;
  apiKey: string;
  userId: string;
  onSearchResults?: (results: SearchPhoto[]) => void;
  photoId?: string;
  /**
   * floating: 화면 우하단 FAB → 패널 (기본)
   * embedded: 부모 화면 위에 absolute overlay로 올림 (상세 보기에서 사용)
   */
  variant?: "floating" | "embedded";
  bottomOffset?: number;
  rightOffset?: number;
};

export default function ChatWidget({
  apiBaseUrl,
  apiKey,
  userId,
  onSearchResults,
  photoId,
  variant = "floating",
  bottomOffset = 24,
  rightOffset = 24,
}: ChatWidgetProps) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<{
    count: number;
    prompt: string;
  } | null>(null);

  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      role: "assistant",
      content: "안녕하세요. 사진 검색을 도와드릴게요.",
    },
  ]);

  const scrollRef = useRef<ScrollView | null>(null);

  const canSend = useMemo(() => input.trim().length > 0 && !loading, [input, loading]);

  const sendMessage = async (overrideMessage?: string) => {
    const trimmed = (overrideMessage ?? input).trim();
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
    if (!overrideMessage) setInput("");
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
          ...(photoId ? { photoId } : {}),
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

      if (data.mode === "delete_confirm") {
        const count = typeof data.count === "number" ? data.count : 0;
        setPendingDelete({
          count,
          prompt:
            typeof data.reply === "string" && data.reply.trim().length > 0
              ? data.reply
              : `${count}장의 사진을 삭제할까요?`,
        });
      } else if (data.mode === "delete") {
        setPendingDelete(null);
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
        <Pressable
          style={[
            styles.fab,
            variant === "embedded" && styles.fabEmbedded,
            { bottom: bottomOffset, right: rightOffset },
          ]}
          onPress={() => setOpen(true)}
        >
          <Text style={styles.fabText}>💬</Text>
        </Pressable>
      )}

      {open && (
        <View
          style={[
            styles.wrapper,
            variant === "embedded" && styles.wrapperEmbedded,
            { bottom: bottomOffset, right: rightOffset },
          ]}
        >
          <View style={styles.header}>
            <View style={styles.headerTitleRow}>
              <Text style={styles.headerTitle}>사진 챗봇</Text>
              {photoId ? (
                <Text style={styles.headerSubtitle} numberOfLines={1}>
                  선택된 사진 편집 가능
                </Text>
              ) : null}
            </View>
            <Pressable onPress={() => setOpen(false)} style={styles.closeButton}>
              <Text style={styles.closeButtonText}>✕</Text>
            </Pressable>
          </View>

          {pendingDelete ? (
            <View style={styles.dangerBanner}>
              <Text style={styles.dangerTitle}>삭제 확인 필요</Text>
              <Text style={styles.dangerText} numberOfLines={3}>
                {pendingDelete.prompt}
              </Text>
              <View style={styles.dangerActions}>
                <Pressable
                  style={[styles.dangerBtn, styles.dangerCancelBtn]}
                  onPress={() => setPendingDelete(null)}
                  disabled={loading}
                >
                  <Text style={styles.dangerCancelText}>취소</Text>
                </Pressable>
                <Pressable
                  style={[styles.dangerBtn, styles.dangerConfirmBtn]}
                  onPress={() => sendMessage("응 다 지워줘")}
                  disabled={loading || pendingDelete.count <= 0}
                >
                  <Text style={styles.dangerConfirmText}>
                    {pendingDelete.count > 0
                      ? `삭제 (${pendingDelete.count}장)`
                      : "삭제"}
                  </Text>
                </Pressable>
              </View>
            </View>
          ) : null}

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
              placeholder={
                photoId
                  ? "예: 태그에 '종강' 추가해줘"
                  : "예: 바다 사진 찾아줘"
              }
              style={styles.input}
              multiline
              maxLength={300}
              editable={!loading}
              onSubmitEditing={() => {
                if (Platform.OS !== "web") sendMessage();
              }}
            />
            <Pressable
              onPress={() => sendMessage()}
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
    position: (Platform.OS === "web" ? "fixed" : "absolute") as any,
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
  fabEmbedded: {
    width: 56,
    height: 56,
    borderRadius: 28,
  },
  fabText: {
    fontSize: 28,
    color: "#fff",
  },
  wrapper: {
    position: (Platform.OS === "web" ? "fixed" : "absolute") as any,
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
  wrapperEmbedded: {
    width: 360,
    height: 380,
  },
  header: {
    height: 58,
    backgroundColor: "#6C63FF",
    paddingHorizontal: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  headerTitleRow: {
    flex: 1,
    paddingRight: 12,
  },
  headerTitle: {
    color: "#fff",
    fontSize: 17,
    fontWeight: "700",
  },
  headerSubtitle: {
    marginTop: 2,
    color: "rgba(255,255,255,0.9)",
    fontSize: 11,
    fontWeight: "600",
  },
  dangerBanner: {
    backgroundColor: "#FFF1F2",
    borderBottomWidth: 1,
    borderBottomColor: "#FFE4E6",
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 6,
  },
  dangerTitle: {
    color: "#9F1239",
    fontWeight: "800",
    fontSize: 13,
  },
  dangerText: {
    color: "#881337",
    fontSize: 12,
    lineHeight: 16,
  },
  dangerActions: {
    flexDirection: "row",
    gap: 8,
    marginTop: 2,
  },
  dangerBtn: {
    flex: 1,
    height: 36,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  dangerCancelBtn: {
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#FECDD3",
  },
  dangerConfirmBtn: {
    backgroundColor: "#E11D48",
  },
  dangerCancelText: {
    color: "#9F1239",
    fontWeight: "800",
    fontSize: 13,
  },
  dangerConfirmText: {
    color: "#FFFFFF",
    fontWeight: "800",
    fontSize: 13,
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