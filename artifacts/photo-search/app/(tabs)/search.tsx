import { Image } from "expo-image";
import React, { useRef, useState } from "react";
import {
  ActivityIndicator,
  Dimensions,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  Modal,
  SafeAreaView,
  ScrollView,
} from "react-native";
import { useBottomTabBarHeight } from "@react-navigation/bottom-tabs";
import { apiFetch } from "@/constants/api";

interface SearchResult {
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
  similarity: number;
  createdAt: string;
}

interface SearchIntent {
  startDate: string | null;
  endDate: string | null;
  keywords: string[];
  category: string | null;
  searchVectorRequired: boolean;
}

interface SearchResponse {
  query: string;
  intent: SearchIntent;
  results: SearchResult[];
}

const COLUMNS = 2;
const GAP = 10;
const H_PAD = 16;
const screenWidth = Dimensions.get("window").width;
const itemSize = (screenWidth - H_PAD * 2 - GAP) / COLUMNS;

function formatDate(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, "0")}.${String(d.getDate()).padStart(2, "0")}`;
}

function SimilarityBadge({ score }: { score: number }) {
  const pct = Math.round(score * 100);
  const bg = pct >= 70 ? "#22c55e" : pct >= 40 ? "#f59e0b" : "#94a3b8";
  return (
    <View style={[styles.badge, { backgroundColor: bg }]}>
      <Text style={styles.badgeText}>{pct}%</Text>
    </View>
  );
}

function IntentChips({ intent }: { intent: SearchIntent }) {
  const chips: string[] = [];
  if (intent.category) chips.push(`카테고리: ${intent.category}`);
  if (intent.startDate) chips.push(`시작: ${intent.startDate}`);
  if (intent.endDate) chips.push(`종료: ${intent.endDate}`);
  intent.keywords.forEach((kw) => chips.push(kw));

  if (chips.length === 0) return null;

  return (
    <View style={styles.intentRow}>
      <Text style={styles.intentLabel}>분석된 의도</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        {chips.map((chip) => (
          <View key={chip} style={styles.chip}>
            <Text style={styles.chipText}>{chip}</Text>
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

function ResultCard({
  item,
  onPress,
}: {
  item: SearchResult;
  onPress: () => void;
}) {
  const topTag =
    item.geminiAnalysis?.tags?.[0] ?? item.searchKeywords?.[0] ?? null;

  return (
    <TouchableOpacity onPress={onPress} style={styles.card} activeOpacity={0.88}>
      <View style={styles.cardImageWrap}>
        <Image
          source={{ uri: item.storageUrl }}
          style={styles.cardImage}
          contentFit="cover"
          transition={150}
        />
        <SimilarityBadge score={item.similarity} />
      </View>
      <View style={styles.cardBody}>
        {topTag ? (
          <Text style={styles.cardTag} numberOfLines={1}>
            {topTag}
          </Text>
        ) : null}
        <Text style={styles.cardDate}>
          {formatDate(item.takenAt ?? item.createdAt)}
        </Text>
      </View>
    </TouchableOpacity>
  );
}

function DetailModal({
  photo,
  onClose,
}: {
  photo: SearchResult;
  onClose: () => void;
}) {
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
          <View style={styles.simBadgeLg}>
            <Text style={styles.simBadgeLgText}>
              유사도 {Math.round(photo.similarity * 100)}%
            </Text>
          </View>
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
          </View>
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

export default function SearchScreen() {
  const inputRef = useRef<TextInput>(null);
  const [query, setQuery] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [response, setResponse] = useState<SearchResponse | null>(null);
  const [selectedPhoto, setSelectedPhoto] = useState<SearchResult | null>(null);

  const handleSearch = async () => {
    if (!query.trim()) return;
    Keyboard.dismiss();
    setIsLoading(true);
    setError(null);
    setResponse(null);

    try {
      const data = await apiFetch<SearchResponse>("/search", {
        method: "POST",
        body: JSON.stringify({ query: query.trim(), limit: 30 }),
      });
      setResponse(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "검색 중 오류가 발생했습니다.");
    } finally {
      setIsLoading(false);
    }
  };

  const results = response?.results ?? [];
  const tabBarHeight = useBottomTabBarHeight();
  // Height of the floating search bar (paddingVertical 12*2 + input height 46)
  const SEARCH_BAR_H = 70;

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      keyboardVerticalOffset={Platform.OS === "ios" ? 88 : 0}
    >
      {/* Scrollable content area — paddingBottom reserves space for search bar + tab bar */}
      <View style={[styles.content, { paddingBottom: SEARCH_BAR_H + tabBarHeight }]}>
        {/* Intent chips */}
        {response?.intent ? <IntentChips intent={response.intent} /> : null}

        {/* States */}
        {isLoading ? (
          <View style={styles.stateBox}>
            <ActivityIndicator size="large" color="#6366f1" />
            <Text style={styles.stateText}>
              AI가 의도를 분석하고 사진을 검색하는 중...
            </Text>
          </View>
        ) : error ? (
          <View style={styles.stateBox}>
            <Text style={styles.errorText}>{error}</Text>
            <TouchableOpacity onPress={handleSearch} style={styles.retryBtn}>
              <Text style={styles.retryBtnText}>다시 시도</Text>
            </TouchableOpacity>
          </View>
        ) : response && results.length === 0 ? (
          <View style={styles.stateBox}>
            <Text style={styles.emptyIcon}>🔍</Text>
            <Text style={styles.emptyTitle}>결과가 없습니다</Text>
            <Text style={styles.emptyDesc}>다른 검색어로 시도해 보세요.</Text>
          </View>
        ) : results.length > 0 ? (
          <FlatList
            data={results}
            keyExtractor={(item) => item.id}
            numColumns={COLUMNS}
            contentContainerStyle={styles.grid}
            columnWrapperStyle={styles.row}
            scrollEnabled={true}
            renderItem={({ item }) => (
              <ResultCard item={item} onPress={() => setSelectedPhoto(item)} />
            )}
            ListHeaderComponent={
              <Text style={styles.resultCount}>{results.length}개 결과</Text>
            }
          />
        ) : (
          <View style={styles.stateBox}>
            <Text style={styles.emptyIcon}>🔮</Text>
            <Text style={styles.emptyTitle}>자연어로 사진을 검색하세요</Text>
            <Text style={styles.emptyDesc}>
              예: "작년에 먹은 음식", "강아지", "바르셀로나 여행"
            </Text>
          </View>
        )}
      </View>

      {/* Sticky bottom search bar — absolutely positioned above the tab bar */}
      <View style={[styles.searchBarOuter, { bottom: tabBarHeight }]}>
        <View style={styles.indigoLine} />
        <View style={styles.searchBarInner}>
          <TextInput
            ref={inputRef}
            style={styles.input}
            placeholder="Gemini에게 추억을 물어보세요"
            placeholderTextColor="#A5B4FC"
            value={query}
            onChangeText={setQuery}
            onSubmitEditing={handleSearch}
            returnKeyType="search"
            clearButtonMode="while-editing"
            autoCorrect={false}
          />
          <TouchableOpacity
            onPress={handleSearch}
            style={[
              styles.sendBtn,
              { opacity: isLoading || !query.trim() ? 0.4 : 1 },
            ]}
            disabled={isLoading || !query.trim()}
          >
            {isLoading ? (
              <ActivityIndicator size="small" color="#fff" />
            ) : (
              <Text style={styles.sendBtnText}>↑</Text>
            )}
          </TouchableOpacity>
        </View>
      </View>

      {selectedPhoto ? (
        <DetailModal
          photo={selectedPhoto}
          onClose={() => setSelectedPhoto(null)}
        />
      ) : null}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#FFFFFF" },
  content: { flex: 1 },

  intentRow: {
    paddingHorizontal: H_PAD,
    paddingTop: 10,
    paddingBottom: 4,
    gap: 6,
  },
  intentLabel: {
    fontSize: 10,
    fontWeight: "700",
    textTransform: "uppercase",
    letterSpacing: 0.8,
    color: "#9CA3AF",
  },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 100,
    marginRight: 6,
    backgroundColor: "#EEF2FF",
    borderWidth: 1,
    borderColor: "#C7D2FE",
  },
  chipText: { fontSize: 12, fontWeight: "500", color: "#6366f1" },

  stateBox: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    padding: 24,
  },
  stateText: { fontSize: 14, textAlign: "center", marginTop: 12, color: "#9CA3AF" },
  errorText: { fontSize: 14, textAlign: "center", color: "#EF4444" },
  retryBtn: {
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 100,
    backgroundColor: "#6366f1",
  },
  retryBtnText: { fontWeight: "600", fontSize: 14, color: "#fff" },
  emptyIcon: { fontSize: 44 },
  emptyTitle: {
    fontSize: 17,
    fontWeight: "700",
    textAlign: "center",
    color: "#111827",
  },
  emptyDesc: {
    fontSize: 13,
    textAlign: "center",
    lineHeight: 20,
    color: "#9CA3AF",
    paddingHorizontal: 16,
  },

  grid: { padding: H_PAD, paddingBottom: 32, gap: GAP },
  row: { gap: GAP },
  resultCount: { fontSize: 12, color: "#9CA3AF", paddingBottom: 6 },

  card: {
    width: itemSize,
    borderRadius: 18,
    overflow: "hidden",
    backgroundColor: "#F9FAFB",
  },
  cardImageWrap: { position: "relative" },
  cardImage: { width: "100%", height: itemSize, backgroundColor: "#F3F4F6" },
  badge: {
    position: "absolute",
    top: 8,
    right: 8,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 100,
  },
  badgeText: { color: "#fff", fontSize: 10, fontWeight: "700" },
  cardBody: { padding: 10, gap: 2 },
  cardTag: { fontSize: 13, fontWeight: "600", color: "#111827" },
  cardDate: { fontSize: 11, color: "#9CA3AF" },

  searchBarOuter: {
    position: "absolute",
    left: 0,
    right: 0,
    backgroundColor: "#FFFFFF",
    borderTopWidth: 2,
    borderTopColor: "#6366f1",
    shadowColor: "#6366f1",
    shadowOffset: { width: 0, height: -6 },
    shadowOpacity: 0.15,
    shadowRadius: 16,
    elevation: 24,
  },
  indigoLine: {
    height: 0,
  },
  searchBarInner: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: H_PAD,
    paddingVertical: 12,
    paddingBottom: 12,
    gap: 10,
  },
  input: {
    flex: 1,
    height: 46,
    borderRadius: 23,
    paddingHorizontal: 18,
    fontSize: 15,
    color: "#1F2937",
    backgroundColor: "#F5F3FF",
    borderWidth: 1.5,
    borderColor: "#C7D2FE",
  },
  sendBtn: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: "#6366f1",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#6366f1",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.4,
    shadowRadius: 8,
    elevation: 6,
  },
  sendBtnText: { color: "#fff", fontSize: 20, fontWeight: "700", marginTop: -2 },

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
  simBadgeLg: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 100,
    backgroundColor: "#EEF2FF",
  },
  simBadgeLgText: { fontSize: 12, fontWeight: "700", color: "#6366f1" },
  modalImage: { width: "100%", height: 360 },
  modalBody: { padding: 16, gap: 12 },
  metaCard: {
    borderRadius: 14,
    padding: 14,
    gap: 6,
    backgroundColor: "#F9FAFB",
  },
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
