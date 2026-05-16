import { Image } from "expo-image";
import { Feather } from "@expo/vector-icons";
import * as ImagePicker from "expo-image-picker";
import * as ImageManipulator from "expo-image-manipulator";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Dimensions,
  FlatList,
  Keyboard,
  Modal,
  Platform,
  RefreshControl,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch, API_BASE_URL, USER_ID, API_KEY } from "@/constants/api";

/* ─── types ─────────────────────────────────────────── */
interface Photo {
  id: string;
  storageUrl: string;
  thumbnailUrl: string | null;
  takenAt: string | null;
  searchKeywords: string[];
  geminiAnalysis: {
    description?: string;
    tags?: string[];
    category?: string;
    text_in_image?: string | null;
  } | null;
  locationName: string | null;
  isFavorite: boolean;
  createdAt: string;
  similarity?: number;
}

interface ChatMessage {
  role: "user" | "model";
  content: string;
}

interface ChatResponse {
  mode?: "chat" | "search";
  reply?: string;
  results?: Photo[];
  error?: string;
}

/* ─── constants ──────────────────────────────────────── */
const COLUMNS = 3;
const GAP = 8;
const H_PAD = 16;
const { width: W, height: H } = Dimensions.get("window");
const TILE = (W - H_PAD * 2 - GAP * (COLUMNS - 1)) / COLUMNS;

/* ─── helpers ────────────────────────────────────────── */
function formatDate(iso: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, "0")}.${String(
    d.getDate(),
  ).padStart(2, "0")}`;
}

/* ─── PhotoDetail modal ──────────────────────────────── */
function PhotoDetail({ photo, onClose }: { photo: Photo; onClose: () => void }) {
  const tags = photo.geminiAnalysis?.tags ?? photo.searchKeywords ?? [];
  const description = photo.geminiAnalysis?.description;
  const textInImage = photo.geminiAnalysis?.text_in_image;

  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={styles.modalContainer}>
        <View style={styles.modalHeader}>
          <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
            <Text style={styles.closeBtnText}>닫기</Text>
          </TouchableOpacity>
          <Text style={styles.modalTitle}>
            {formatDate(photo.takenAt ?? photo.createdAt)}
          </Text>
          <View style={{ width: 48 }} />
        </View>

        <ScrollView>
          <Image
            source={{ uri: photo.storageUrl }}
            style={styles.modalImage}
            contentFit="contain"
            transition={200}
          />
          <View style={styles.modalBody}>
            {description ? (
              <View style={styles.metaCard}>
                <Text style={styles.metaLabel}>설명</Text>
                <Text style={styles.metaValue}>{description}</Text>
              </View>
            ) : null}

            {tags.length > 0 ? (
              <View style={styles.metaCard}>
                <Text style={styles.metaLabel}>태그</Text>
                <View style={styles.tagRow}>
                  {tags.map((tag) => (
                    <View key={tag} style={styles.tag}>
                      <Text style={styles.tagText}>{tag}</Text>
                    </View>
                  ))}
                </View>
              </View>
            ) : null}

            {textInImage ? (
              <View style={styles.metaCard}>
                <Text style={styles.metaLabel}>이미지 속 텍스트</Text>
                <Text style={styles.metaValue}>{textInImage}</Text>
              </View>
            ) : null}

            {photo.locationName ? (
              <View style={styles.metaCard}>
                <Text style={styles.metaLabel}>위치</Text>
                <Text style={styles.metaValue}>{photo.locationName}</Text>
              </View>
            ) : null}
          </View>
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

/* ─── PhotoTile ──────────────────────────────────────── */
function PhotoTile({ photo, onPress }: { photo: Photo; onPress: () => void }) {
  const topKeyword = photo.geminiAnalysis?.tags?.[0] ?? photo.searchKeywords?.[0] ?? null;

  return (
    <TouchableOpacity onPress={onPress} style={styles.tile} activeOpacity={0.88}>
      <Image
        source={{ uri: photo.storageUrl }}
        style={styles.tileImage}
        contentFit="cover"
        transition={200}
      />
      {topKeyword ? (
        <View style={styles.tileOverlay}>
          <Text style={styles.tileLabel} numberOfLines={1}>
            {topKeyword}
          </Text>
        </View>
      ) : null}
    </TouchableOpacity>
  );
}

/* ─── Main Screen ────────────────────────────────────── */
export default function GalleryScreen() {
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const chatScrollRef = useRef<ScrollView>(null);

  const [selectedPhoto, setSelectedPhoto] = useState<Photo | null>(null);

  const [chatOpen, setChatOpen] = useState(false);
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      role: "model",
      content: "안녕하세요. 사진 검색을 도와드릴게요.",
    },
  ]);
  const [chatLoading, setChatLoading] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  const [isUploading, setIsUploading] = useState(false);
  const [localPhotos, setLocalPhotos] = useState<Photo[]>([]);
  const [isFiltered, setIsFiltered] = useState(false);

  const { data, isLoading, isError, error, refetch, isRefetching } = useQuery({
    queryKey: ["photos"],
    queryFn: async () => {
      console.log("[Gallery] Fetching photos from:", `${API_BASE_URL}/api/photos?limit=200`);
      try {
        const result = await apiFetch<{ photos: Photo[] }>("/photos?limit=200");
        console.log("[Gallery] Photos loaded:", result?.photos?.length ?? 0);
        return result;
      } catch (err) {
        console.error("[Gallery] Photos fetch FAILED:", String(err));
        throw err;
      }
    },
    retry: 2,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });

  useEffect(() => {
    if (error) console.error("[Gallery] Query error state:", String(error));
  }, [error]);

  useEffect(() => {
    if (data?.photos && !isFiltered) {
      setLocalPhotos(data.photos);
    }
  }, [data, isFiltered]);

  const allPhotos = useMemo(() => localPhotos, [localPhotos]);
  const displayPhotos: Photo[] = allPhotos;

  useEffect(() => {
    if (!chatOpen) return;
    const timer = setTimeout(() => {
      chatScrollRef.current?.scrollToEnd({ animated: true });
    }, 50);
    return () => clearTimeout(timer);
  }, [messages, chatLoading, chatOpen]);

  const restoreAllPhotos = useCallback(() => {
    setLocalPhotos(data?.photos ?? []);
    setIsFiltered(false);
  }, [data]);

  /* ── compress image before upload ── */
  const compressImage = useCallback(
    async (
      asset: ImagePicker.ImagePickerAsset,
    ): Promise<{ uri: string; mimeType: string; fileName: string }> => {
      if (Platform.OS === "web") {
        return {
          uri: asset.uri,
          mimeType: asset.mimeType ?? "image/jpeg",
          fileName: asset.fileName ?? `photo_${Date.now()}.jpg`,
        };
      }

      const MAX_SIDE = 1920;
      const { width = 0, height = 0 } = asset;
      const needsResize = width > MAX_SIDE || height > MAX_SIDE;

      const resize = needsResize
        ? width >= height
          ? [{ resize: { width: MAX_SIDE } }]
          : [{ resize: { height: MAX_SIDE } }]
        : [];

      const manipResult = await ImageManipulator.manipulateAsync(
        asset.uri,
        resize as ImageManipulator.Action[],
        { compress: 0.72, format: ImageManipulator.SaveFormat.JPEG },
      );

      return {
        uri: manipResult.uri,
        mimeType: "image/jpeg",
        fileName: asset.fileName?.replace(/\.[^.]+$/, ".jpg") ?? `photo_${Date.now()}.jpg`,
      };
    },
    [],
  );

  /* ── upload ── */
  const handleUpload = useCallback(async () => {
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== "granted") {
      Alert.alert("권한 필요", "사진 라이브러리 접근 권한이 필요합니다.");
      return;
    }

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      quality: 1,
      allowsMultipleSelection: true,
      selectionLimit: 20,
    });

    if (result.canceled || !result.assets?.length) return;

    const assets = result.assets;
    setIsUploading(true);
    let successCount = 0;
    let failCount = 0;

    for (const asset of assets) {
      try {
        const compressed = await compressImage(asset);
        const formData = new FormData();

        if (Platform.OS === "web") {
          const fetchRes = await fetch(compressed.uri);
          const blob = await fetchRes.blob();
          formData.append("photo", blob, compressed.fileName);
        } else {
          formData.append("photo", {
            uri: compressed.uri,
            name: compressed.fileName,
            type: compressed.mimeType,
          } as unknown as Blob);
        }

        const uploadUrl = `${API_BASE_URL}/api/photos/upload`;
        console.log("[Upload] POST →", uploadUrl);

        const uploadRes = await fetch(uploadUrl, {
          method: "POST",
          headers: { "x-api-key": API_KEY, "x-user-id": USER_ID },
          body: formData,
        });

        console.log("[Upload] Response status:", uploadRes.status);

        if (!uploadRes.ok) {
          const body = await uploadRes.text();
          console.error("[Upload] Failed:", body);
          throw new Error(body);
        }

        successCount++;
      } catch {
        failCount++;
      }
    }

    setIsUploading(false);

    if (successCount > 0) {
      const msg =
        failCount > 0
          ? `${successCount}장 업로드 완료, ${failCount}장 실패. AI 분석이 곧 시작됩니다.`
          : `${successCount}장 업로드 완료! AI 분석이 곧 시작됩니다.`;

      Alert.alert("업로드 완료", msg, [
        {
          text: "확인",
          onPress: () => {
            setIsFiltered(false);
            queryClient.invalidateQueries({ queryKey: ["photos"] }).catch(() => {});
          },
        },
      ]);
    } else {
      Alert.alert("오류", "업로드에 실패했습니다. 다시 시도해 주세요.");
    }
  }, [compressImage, queryClient]);

  
  /* ── chat ── */
  const handleSend = useCallback(async () => {
    const text = input.trim();
    if (!text || chatLoading) return;

    Keyboard.dismiss();
    setChatLoading(true);
    setChatError(null);

    const userMessage: ChatMessage = { role: "user", content: text };
    const nextMessages = [...messages, userMessage];
    setMessages(nextMessages);
    setInput("");

    try {
      const response = await fetch(`${API_BASE_URL}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-api-key": API_KEY, "x-user-id": USER_ID },
        body: JSON.stringify({ message: text, history: messages }),
      });

      const data: ChatResponse = await response.json();
      console.log("[Chat] 서버 응답 원본:", data); // F12 콘솔에서 서버가 보낸 값을 꼭 확인하세요!

      // 1. 챗봇 답변은 무조건 화면에 표시
      const botReply = data.reply || "관련 사진을 찾지 못했어요.";
      setMessages((prev) => [...prev, { role: "model", content: botReply }]);

      // 2. 검색 결과 처리 (조건 완화)
      if (data.results && Array.isArray(data.results) && data.results.length > 0) {
        setLocalPhotos([...data.results]);
        setIsFiltered(true);
      } else if (text.includes("찾아") || text.includes("검색")) {
        // 검색을 시도했는데 결과가 0장인 경우
        Alert.alert("검색 결과 0장", `'${text}'에 대한 결과가 없습니다. 점수 기준을 확인하세요.`);
      }
    } catch (err) {
      setChatError("서버 응답 오류");
      setMessages((prev) => [...prev, { role: "model", content: "서버와 통신할 수 없습니다." }]);
    } finally {
      setChatLoading(false);
    }
  }, [input, chatLoading, messages]);

  const renderItem = useCallback(
    ({ item }: { item: Photo }) => (
      <PhotoTile photo={item} onPress={() => setSelectedPhoto(item)} />
    ),
    [],
  );

  const keyExtractor = useCallback((item: Photo) => item.id, []);

  const ListHeader = (
    <View style={styles.listHeader}>
      <View style={styles.listHeaderRow}>
        <Text style={styles.photoCount}>
          {isFiltered ? `검색 결과 ${allPhotos.length}장` : `${allPhotos.length}장`}
        </Text>

        {isFiltered ? (
          <TouchableOpacity onPress={restoreAllPhotos} style={styles.resetBtn}>
            <Text style={styles.resetBtnText}>전체 보기</Text>
          </TouchableOpacity>
        ) : null}
      </View>
    </View>
  );

  const ListEmpty = isLoading ? (
    <View style={styles.stateBox}>
      <ActivityIndicator size="large" color="#6366f1" />
      <Text style={styles.stateText}>사진 불러오는 중...</Text>
    </View>
  ) : isError && allPhotos.length === 0 ? (
    <View style={styles.stateBox}>
      <Text style={styles.errorText}>사진을 불러올 수 없습니다.</Text>
      <TouchableOpacity onPress={() => refetch()} style={styles.retryBtn}>
        <Text style={styles.retryBtnText}>다시 시도</Text>
      </TouchableOpacity>
    </View>
  ) : (
    <View style={styles.stateBox}>
      <Text style={styles.emptyIcon}>📷</Text>
      <Text style={styles.emptyTitle}>
        {isFiltered ? "검색 결과가 없습니다" : "사진이 없습니다"}
      </Text>
      <Text style={styles.emptyDesc}>
        {isFiltered
          ? "다른 검색어로 다시 시도해 보세요."
          : "사진을 업로드하면 여기에 표시됩니다."}
      </Text>
    </View>
  );

  return (
    <View style={styles.root}>
      <StatusBar barStyle="dark-content" />

      <View style={[styles.navHeader, { paddingTop: insets.top }]}>
        <Text style={styles.navTitle}>갤러리</Text>
      </View>

      <FlatList
        data={displayPhotos}
        renderItem={renderItem}
        keyExtractor={keyExtractor}
        numColumns={COLUMNS}
        contentContainerStyle={[
          styles.grid,
          { paddingBottom: (chatOpen ? 300 : 110) + insets.bottom },
        ]}
        columnWrapperStyle={styles.row}
        refreshControl={
          <RefreshControl refreshing={isRefetching} onRefresh={refetch} tintColor="#6366f1" />
        }
        ListHeaderComponent={ListHeader}
        ListEmptyComponent={ListEmpty}
      />

      <TouchableOpacity
        onPress={handleUpload}
        style={[styles.uploadFab, { bottom: 24 + insets.bottom }]}
        disabled={isUploading}
        activeOpacity={0.85}
      >
        {isUploading ? (
          <ActivityIndicator size="small" color="#fff" />
        ) : (
          <Feather name="plus" size={24} color="#fff" />
        )}
      </TouchableOpacity>

      {!chatOpen ? (
        <TouchableOpacity
          onPress={() => setChatOpen(true)}
          style={[styles.chatFab, { bottom: 24 + insets.bottom }]}
          activeOpacity={0.9}
        >
          <Text style={styles.chatFabText}>💬</Text>
        </TouchableOpacity>
      ) : (
        <View style={[styles.chatWidget, { bottom: 24 + insets.bottom }]}>
          <View style={styles.chatWidgetHeader}>
            <Text style={styles.chatWidgetTitle}>사진 검색 챗봇</Text>

            <View style={styles.chatWidgetHeaderActions}>
              {isFiltered ? (
                <TouchableOpacity onPress={restoreAllPhotos} style={styles.headerMiniBtn}>
                  <Text style={styles.headerMiniBtnText}>전체</Text>
                </TouchableOpacity>
              ) : null}

              <TouchableOpacity
                onPress={() => setChatOpen(false)}
                style={styles.chatCloseBtn}
                activeOpacity={0.85}
              >
                <Text style={styles.chatCloseBtnText}>✕</Text>
              </TouchableOpacity>
            </View>
          </View>

          <ScrollView
            ref={chatScrollRef}
            style={styles.chatWidgetBody}
            contentContainerStyle={styles.chatWidgetBodyContent}
          >
            {messages.map((msg, index) => (
              <View
                key={`${msg.role}-${index}`}
                style={[
                  styles.chatBubble,
                  msg.role === "user" ? styles.chatUserBubble : styles.chatBotBubble,
                ]}
              >
                <Text style={styles.chatRole}>{msg.role === "user" ? "나" : "챗봇"}</Text>
                <Text style={styles.chatText}>{msg.content}</Text>
              </View>
            ))}

            {chatLoading ? (
              <View style={[styles.chatBubble, styles.chatBotBubble]}>
                <ActivityIndicator size="small" color="#6366f1" />
              </View>
            ) : null}

            {chatError ? <Text style={styles.chatError}>{chatError}</Text> : null}
          </ScrollView>

          <View style={styles.chatInputRow}>
            <TextInput
              style={styles.chatInput}
              placeholder="예: 바다 사진 찾아줘"
              placeholderTextColor="#9CA3AF"
              value={input}
              onChangeText={setInput}
              returnKeyType="send"
              autoCorrect={false}
              multiline
              blurOnSubmit={false}
              onKeyPress={(e) => {
                if (Platform.OS === "web") {
                  const nativeEvent = e.nativeEvent as unknown as {
                    key?: string;
                    shiftKey?: boolean;
                  };

                  if (nativeEvent.key === "Enter" && !nativeEvent.shiftKey) {
                    e.preventDefault?.();
                    handleSend();
                  }
                }
              }}
            />

            {input.length > 0 ? (
              <TouchableOpacity onPress={() => setInput("")} style={styles.clearIconBtn}>
                <Feather name="x" size={14} color="#9CA3AF" />
              </TouchableOpacity>
            ) : null}

            <TouchableOpacity
              onPress={handleSend}
              style={[styles.sendBtn, { opacity: chatLoading || !input.trim() ? 0.45 : 1 }]}
              disabled={chatLoading || !input.trim()}
            >
              {chatLoading ? (
                <ActivityIndicator size="small" color="#fff" />
              ) : (
                <Feather name="send" size={16} color="#fff" />
              )}
            </TouchableOpacity>
          </View>
        </View>
      )}

      {selectedPhoto ? (
        <PhotoDetail photo={selectedPhoto} onClose={() => setSelectedPhoto(null)} />
      ) : null}
    </View>
  );
}

/* ─── styles ─────────────────────────────────────────── */
const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#FFFFFF" },

  navHeader: {
    backgroundColor: "#FFFFFF",
    paddingHorizontal: H_PAD,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#E5E7EB",
  },
  navTitle: { fontSize: 28, fontWeight: "700", color: "#111827" },

  grid: { paddingHorizontal: H_PAD, paddingTop: 8 },
  row: { gap: GAP, marginBottom: GAP },

  listHeader: {
    paddingBottom: 8,
    paddingTop: 4,
  },
  listHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  photoCount: { fontSize: 12, color: "#9CA3AF" },
  resetBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: "#EEF2FF",
  },
  resetBtnText: {
    fontSize: 12,
    fontWeight: "700",
    color: "#6366f1",
  },

  tile: {
    width: TILE,
    height: TILE,
    borderRadius: 18,
    overflow: "hidden",
    position: "relative",
  },
  tileImage: { width: "100%", height: "100%", backgroundColor: "#F3F4F6" },
  tileOverlay: {
    position: "absolute",
    bottom: 6,
    left: 6,
    backgroundColor: "rgba(0,0,0,0.28)",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 100,
  },
  tileLabel: { color: "#fff", fontSize: 9, fontWeight: "600", letterSpacing: 0.2 },

  stateBox: {
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    paddingVertical: 80,
    paddingHorizontal: 32,
  },
  stateText: { fontSize: 14, textAlign: "center", color: "#9CA3AF" },
  errorText: { fontSize: 14, textAlign: "center", color: "#EF4444" },
  retryBtn: {
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 100,
    backgroundColor: "#6366f1",
  },
  retryBtnText: { fontWeight: "600", fontSize: 14, color: "#fff" },
  emptyIcon: { fontSize: 44 },
  emptyTitle: { fontSize: 17, fontWeight: "700", textAlign: "center", color: "#111827" },
  emptyDesc: { fontSize: 14, textAlign: "center", color: "#9CA3AF", lineHeight: 20 },

  uploadFab: {
    position: "absolute",
    left: 20,
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: "#6366f1",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#6366f1",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.35,
    shadowRadius: 10,
    elevation: 8,
  },

  chatFab: {
    position: "absolute",
    right: 20,
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: "#6366f1",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#6366f1",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.35,
    shadowRadius: 10,
    elevation: 8,
  },
  chatFabText: {
    fontSize: 24,
  },

  chatWidget: {
    position: "absolute",
    right: 20,
    width: Math.min(360, W - 32),
    height: Math.min(480, H * 0.65),
    backgroundColor: "#FFFFFF",
    borderRadius: 22,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: "#E5E7EB",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.16,
    shadowRadius: 18,
    elevation: 14,
  },
  chatWidgetHeader: {
    height: 56,
    backgroundColor: "#6366f1",
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  chatWidgetTitle: {
    color: "#FFFFFF",
    fontSize: 16,
    fontWeight: "700",
  },
  chatWidgetHeaderActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  headerMiniBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.2)",
  },
  headerMiniBtnText: {
    color: "#FFFFFF",
    fontSize: 12,
    fontWeight: "700",
  },
  chatCloseBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: "rgba(255,255,255,0.18)",
    alignItems: "center",
    justifyContent: "center",
  },
  chatCloseBtnText: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "700",
  },

  chatWidgetBody: {
    flex: 1,
    backgroundColor: "#F8FAFC",
  },
  chatWidgetBodyContent: {
    padding: 12,
    gap: 8,
  },

  chatBubble: {
    maxWidth: "86%",
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 12,
  },
  chatUserBubble: {
    alignSelf: "flex-end",
    backgroundColor: "#DBEAFE",
  },
  chatBotBubble: {
    alignSelf: "flex-start",
    backgroundColor: "#F3F4F6",
  },
  chatRole: {
    fontSize: 11,
    fontWeight: "700",
    marginBottom: 2,
    color: "#374151",
  },
  chatText: {
    fontSize: 13,
    color: "#111827",
    lineHeight: 18,
  },
  chatError: {
    marginTop: 4,
    fontSize: 12,
    color: "#EF4444",
  },

  chatInputRow: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: "#E5E7EB",
    backgroundColor: "#FFFFFF",
  },
  chatInput: {
    flex: 1,
    minHeight: 42,
    maxHeight: 90,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#D1D5DB",
    backgroundColor: "#FFFFFF",
    fontSize: 14,
    color: "#111827",
  },
  clearIconBtn: {
    padding: 4,
    marginBottom: 8,
  },
  sendBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "#6366f1",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 1,
  },

  modalContainer: { flex: 1, backgroundColor: "#FFFFFF" },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: "#F3F4F6",
  },
  closeBtn: { width: 48 },
  closeBtnText: { fontSize: 16, color: "#6366f1" },
  modalTitle: { fontSize: 15, fontWeight: "600", color: "#111827" },
  modalImage: { width: "100%", height: 360 },
  modalBody: { padding: 16, gap: 12 },
  metaCard: { borderRadius: 14, padding: 14, gap: 6, backgroundColor: "#F9FAFB" },
  metaLabel: {
    fontSize: 10,
    fontWeight: "700",
    textTransform: "uppercase",
    letterSpacing: 0.8,
    color: "#9CA3AF",
  },
  metaValue: { fontSize: 14, lineHeight: 20, color: "#111827" },
  tagRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  tag: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 100,
    backgroundColor: "#EEF2FF",
  },
  tagText: { fontSize: 12, fontWeight: "500", color: "#6366f1" },
});