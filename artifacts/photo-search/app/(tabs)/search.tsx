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
import { apiFetch } from "@/constants/api";
import { useColors } from "@/hooks/useColors";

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
const GAP = 8;
const PADDING = 16;
const screenWidth = Dimensions.get("window").width;
const itemSize = (screenWidth - PADDING * 2 - GAP * (COLUMNS - 1)) / COLUMNS;

function formatDate(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, "0")}.${String(d.getDate()).padStart(2, "0")}`;
}

function SimilarityBadge({ score }: { score: number }) {
  const pct = Math.round(score * 100);
  const color =
    pct >= 70 ? "#22c55e" : pct >= 40 ? "#f59e0b" : "#94a3b8";
  return (
    <View style={[styles.badge, { backgroundColor: color }]}>
      <Text style={styles.badgeText}>{pct}%</Text>
    </View>
  );
}

function IntentChips({ intent }: { intent: SearchIntent }) {
  const colors = useColors();
  const chips: string[] = [];
  if (intent.category) chips.push(`카테고리: ${intent.category}`);
  if (intent.startDate) chips.push(`시작: ${intent.startDate}`);
  if (intent.endDate) chips.push(`종료: ${intent.endDate}`);
  intent.keywords.forEach((kw) => chips.push(kw));

  if (chips.length === 0) return null;

  return (
    <View style={styles.intentRow}>
      <Text style={[styles.intentLabel, { color: colors.mutedForeground }]}>
        분석된 의도
      </Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipsScroll}>
        {chips.map((chip) => (
          <View
            key={chip}
            style={[styles.chip, { backgroundColor: colors.secondary, borderColor: colors.border }]}
          >
            <Text style={[styles.chipText, { color: colors.secondaryForeground }]}>
              {chip}
            </Text>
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
  const colors = useColors();
  const topTag =
    item.geminiAnalysis?.tags?.[0] ?? item.searchKeywords?.[0] ?? null;

  return (
    <TouchableOpacity
      onPress={onPress}
      style={[styles.card, { backgroundColor: colors.card }]}
      activeOpacity={0.8}
    >
      <View style={styles.cardImageWrap}>
        <Image
          source={{ uri: item.storageUrl }}
          style={[styles.cardImage, { backgroundColor: colors.muted }]}
          contentFit="cover"
          transition={150}
        />
        <SimilarityBadge score={item.similarity} />
      </View>
      <View style={styles.cardBody}>
        {topTag ? (
          <Text
            style={[styles.cardTag, { color: colors.foreground }]}
            numberOfLines={1}
          >
            {topTag}
          </Text>
        ) : null}
        <Text style={[styles.cardDate, { color: colors.mutedForeground }]}>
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
  const colors = useColors();
  const tags = photo.geminiAnalysis?.tags ?? photo.searchKeywords ?? [];
  const description = photo.geminiAnalysis?.description;
  const textInImage = photo.geminiAnalysis?.text_in_image;

  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <SafeAreaView
        style={[styles.modalContainer, { backgroundColor: colors.background }]}
      >
        <View style={[styles.modalHeader, { borderBottomColor: colors.border }]}>
          <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
            <Text style={[styles.closeBtnText, { color: colors.primary }]}>
              닫기
            </Text>
          </TouchableOpacity>
          <Text style={[styles.modalTitle, { color: colors.foreground }]}>
            {formatDate(photo.takenAt ?? photo.createdAt)}
          </Text>
          <View style={[styles.simBadgeLg, { backgroundColor: "#2f95dc22" }]}>
            <Text style={[styles.simBadgeLgText, { color: colors.primary }]}>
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
              <View style={[styles.metaCard, { backgroundColor: colors.card }]}>
                <Text style={[styles.metaLabel, { color: colors.mutedForeground }]}>
                  설명
                </Text>
                <Text style={[styles.metaValue, { color: colors.foreground }]}>
                  {description}
                </Text>
              </View>
            ) : null}

            {tags.length > 0 ? (
              <View style={[styles.metaCard, { backgroundColor: colors.card }]}>
                <Text style={[styles.metaLabel, { color: colors.mutedForeground }]}>
                  태그
                </Text>
                <View style={styles.tagRow}>
                  {tags.map((tag) => (
                    <View
                      key={tag}
                      style={[styles.tag, { backgroundColor: colors.muted }]}
                    >
                      <Text style={[styles.tagText, { color: colors.foreground }]}>
                        {tag}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            ) : null}

            {textInImage ? (
              <View style={[styles.metaCard, { backgroundColor: colors.card }]}>
                <Text style={[styles.metaLabel, { color: colors.mutedForeground }]}>
                  이미지 속 텍스트
                </Text>
                <Text style={[styles.metaValue, { color: colors.foreground }]}>
                  {textInImage}
                </Text>
              </View>
            ) : null}
          </View>
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

export default function SearchScreen() {
  const colors = useColors();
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

  return (
    <KeyboardAvoidingView
      style={[styles.container, { backgroundColor: colors.background }]}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      {/* Search Bar */}
      <View style={[styles.searchBar, { borderBottomColor: colors.border }]}>
        <View
          style={[
            styles.inputWrap,
            { backgroundColor: colors.secondary, borderColor: colors.border },
          ]}
        >
          <TextInput
            ref={inputRef}
            style={[styles.input, { color: colors.foreground }]}
            placeholder="강아지 사진 찾아줘, 바르셀로나 여행..."
            placeholderTextColor={colors.mutedForeground}
            value={query}
            onChangeText={setQuery}
            onSubmitEditing={handleSearch}
            returnKeyType="search"
            clearButtonMode="while-editing"
            autoCorrect={false}
          />
        </View>
        <TouchableOpacity
          onPress={handleSearch}
          style={[styles.searchBtn, { backgroundColor: colors.primary }]}
          disabled={isLoading || !query.trim()}
        >
          <Text style={[styles.searchBtnText, { color: colors.primaryForeground }]}>
            검색
          </Text>
        </TouchableOpacity>
      </View>

      {/* Intent chips */}
      {response?.intent ? <IntentChips intent={response.intent} /> : null}

      {/* States */}
      {isLoading ? (
        <View style={styles.stateBox}>
          <ActivityIndicator size="large" color={colors.primary} />
          <Text style={[styles.stateText, { color: colors.mutedForeground }]}>
            AI가 의도를 분석하고 사진을 검색하는 중...
          </Text>
        </View>
      ) : error ? (
        <View style={styles.stateBox}>
          <Text style={[styles.errorText, { color: colors.destructive }]}>
            {error}
          </Text>
          <TouchableOpacity onPress={handleSearch} style={[styles.retryBtn, { backgroundColor: colors.primary }]}>
            <Text style={[styles.retryBtnText, { color: colors.primaryForeground }]}>
              다시 시도
            </Text>
          </TouchableOpacity>
        </View>
      ) : response && results.length === 0 ? (
        <View style={styles.stateBox}>
          <Text style={styles.emptyIcon}>🔍</Text>
          <Text style={[styles.emptyTitle, { color: colors.foreground }]}>
            결과가 없습니다
          </Text>
          <Text style={[styles.emptyDesc, { color: colors.mutedForeground }]}>
            다른 검색어로 시도해 보세요.
          </Text>
        </View>
      ) : results.length > 0 ? (
        <FlatList
          data={results}
          keyExtractor={(item) => item.id}
          numColumns={COLUMNS}
          contentContainerStyle={styles.grid}
          columnWrapperStyle={styles.row}
          renderItem={({ item }) => (
            <ResultCard
              item={item}
              onPress={() => setSelectedPhoto(item)}
            />
          )}
          ListHeaderComponent={
            <Text style={[styles.resultCount, { color: colors.mutedForeground }]}>
              {results.length}개 결과
            </Text>
          }
        />
      ) : (
        <View style={styles.stateBox}>
          <Text style={styles.emptyIcon}>🔎</Text>
          <Text style={[styles.emptyTitle, { color: colors.foreground }]}>
            자연어로 사진을 검색하세요
          </Text>
          <Text style={[styles.emptyDesc, { color: colors.mutedForeground }]}>
            예: "작년에 먹은 음식", "강아지", "바르셀로나 여행"
          </Text>
        </View>
      )}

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
  container: { flex: 1 },
  searchBar: {
    flexDirection: "row",
    padding: 12,
    gap: 8,
    borderBottomWidth: 1,
    alignItems: "center",
  },
  inputWrap: {
    flex: 1,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 12,
    height: 42,
    justifyContent: "center",
  },
  input: { fontSize: 15, height: "100%" },
  searchBtn: {
    paddingHorizontal: 16,
    height: 42,
    borderRadius: 10,
    justifyContent: "center",
    alignItems: "center",
  },
  searchBtnText: { fontWeight: "700", fontSize: 14 },
  intentRow: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 4, gap: 6 },
  intentLabel: { fontSize: 11, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.5 },
  chipsScroll: { flexDirection: "row" },
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 100,
    marginRight: 6,
    borderWidth: 1,
  },
  chipText: { fontSize: 12, fontWeight: "500" },
  stateBox: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 24 },
  stateText: { fontSize: 14, textAlign: "center", marginTop: 12 },
  errorText: { fontSize: 14, textAlign: "center" },
  retryBtn: { paddingHorizontal: 20, paddingVertical: 10, borderRadius: 8 },
  retryBtnText: { fontWeight: "600", fontSize: 14 },
  emptyIcon: { fontSize: 48 },
  emptyTitle: { fontSize: 18, fontWeight: "700", textAlign: "center" },
  emptyDesc: { fontSize: 14, textAlign: "center", lineHeight: 20 },
  grid: { padding: PADDING, gap: GAP },
  row: { gap: GAP },
  resultCount: { fontSize: 12, paddingBottom: 4 },
  card: { width: itemSize, borderRadius: 12, overflow: "hidden" },
  cardImageWrap: { position: "relative" },
  cardImage: { width: "100%", height: itemSize, borderRadius: 10 },
  badge: {
    position: "absolute",
    top: 6,
    right: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 100,
  },
  badgeText: { color: "#fff", fontSize: 11, fontWeight: "700" },
  cardBody: { padding: 8, gap: 2 },
  cardTag: { fontSize: 13, fontWeight: "600" },
  cardDate: { fontSize: 11 },
  // Modal
  modalContainer: { flex: 1 },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
  },
  closeBtn: { width: 48 },
  closeBtnText: { fontSize: 16 },
  modalTitle: { fontSize: 15, fontWeight: "600" },
  simBadgeLg: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8 },
  simBadgeLgText: { fontSize: 12, fontWeight: "700" },
  modalImage: { width: "100%", height: 360 },
  modalBody: { padding: 16, gap: 12 },
  metaCard: { borderRadius: 10, padding: 12, gap: 6 },
  metaLabel: {
    fontSize: 11,
    fontWeight: "700",
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  metaValue: { fontSize: 14, lineHeight: 20 },
  tagRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  tag: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 100 },
  tagText: { fontSize: 12, fontWeight: "500" },
});
