import React, { useState } from "react";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
} from "react-native";

type ChatMessage = {
  role: "user" | "model";
  content: string;
};

export default function SearchScreen() {
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(false);

  const handleSend = async () => {
    const text = input.trim();
    if (!text || loading) return;

    const userMessage: ChatMessage = {
      role: "user",
      content: text,
    };

    const nextMessages = [...messages, userMessage];
    setMessages(nextMessages);
    setInput("");
    setLoading(true);

    try {
      const response = await fetch("http://localhost:12345/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": "devkey123",
        },
        body: JSON.stringify({
          message: text,
          history: messages,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data?.error || "챗봇 요청 실패");
      }

      setMessages([
        ...nextMessages,
        {
          role: "model",
          content: data.reply ?? "응답이 없습니다.",
        },
      ]);
    } catch (error) {
      console.error("chat error:", error);
      setMessages([
        ...nextMessages,
        {
          role: "model",
          content: "오류가 발생했습니다.",
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <Text style={styles.title}>챗봇 테스트</Text>

      <ScrollView
        style={styles.chatArea}
        contentContainerStyle={styles.chatContent}
      >
        {messages.length === 0 ? (
          <Text style={styles.emptyText}>메시지를 입력해보세요.</Text>
        ) : (
          messages.map((msg, index) => (
            <View
              key={index}
              style={[
                styles.bubble,
                msg.role === "user" ? styles.userBubble : styles.botBubble,
              ]}
            >
              <Text style={styles.roleText}>
                {msg.role === "user" ? "나" : "챗봇"}
              </Text>
              <Text style={styles.messageText}>{msg.content}</Text>
            </View>
          ))
        )}
      </ScrollView>

      <View style={styles.inputRow}>
        <TextInput
          style={styles.input}
          placeholder="메시지를 입력하세요"
          value={input}
          onChangeText={setInput}
        />
        <TouchableOpacity
          style={[styles.button, loading && styles.buttonDisabled]}
          onPress={handleSend}
          disabled={loading}
        >
          <Text style={styles.buttonText}>{loading ? "전송중" : "전송"}</Text>
        </TouchableOpacity>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#ffffff",
    padding: 16,
  },
  title: {
    fontSize: 24,
    fontWeight: "700",
    marginBottom: 12,
  },
  chatArea: {
    flex: 1,
  },
  chatContent: {
    paddingBottom: 12,
  },
  emptyText: {
    marginTop: 20,
    color: "#666",
    fontSize: 16,
  },
  bubble: {
    maxWidth: "80%",
    padding: 12,
    borderRadius: 12,
    marginBottom: 10,
  },
  userBubble: {
    alignSelf: "flex-end",
    backgroundColor: "#dbeafe",
  },
  botBubble: {
    alignSelf: "flex-start",
    backgroundColor: "#f3f4f6",
  },
  roleText: {
    fontSize: 12,
    fontWeight: "700",
    marginBottom: 4,
  },
  messageText: {
    fontSize: 15,
    color: "#111",
  },
  inputRow: {
    flexDirection: "row",
    marginTop: 12,
    gap: 8,
  },
  input: {
    flex: 1,
    borderWidth: 1,
    borderColor: "#d1d5db",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: "#fff",
  },
  button: {
    backgroundColor: "#2563eb",
    borderRadius: 10,
    justifyContent: "center",
    paddingHorizontal: 16,
  },
  buttonDisabled: {
    backgroundColor: "#93c5fd",
  },
  buttonText: {
    color: "#fff",
    fontWeight: "700",
  },
});