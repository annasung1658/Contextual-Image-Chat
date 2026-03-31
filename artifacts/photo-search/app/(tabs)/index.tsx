import { Image } from "expo-image";
import React, { useCallback, useState } from "react";
import {
  ActivityIndicator,
  Dimensions,
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  Modal,
  SafeAreaView,
  ScrollView,
} from "react-native";
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "@/constants/api";
import { useColors } from "@/hooks/useColors";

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
}

const COLUMNS = 3;
const GAP = 2;
const screenWidth = Dimensions.get("window").width;
const itemSize = (screenWidth - GAP * (COLUMNS + 1)) / COLUMNS;

function formatDate(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, "0")}.${String(d.getDate()).padStart(2, "0")}`;
}

function PhotoDetail({ photo, onClose }: { photo: Photo; onClose: () => void }) {
  const colors = useColors();
  const tags = photo.geminiAnalysis?.tags ?? photo.searchKeywords ?? [];
  const description = photo.geminiAnalysis?.description;
  const textInImage = photo.geminiAnalysis?.text_in_image;

  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={[styles.modalContainer, { backgroundColor: colors.background }]}>
        <View style={[styles.modalHeader, { borderBottomColor: colors.border }]}>
          <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
            <Text style={[styles.closeBtnText, { color: colors.primary }]}>닫기</Text>
          </TouchableOpacity>
          <Text style={[styles.modalTitle, { color: colors.foreground }]}>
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
              <View style={[styles.metaCard, { backgroundColor: colors.card }]}>
                <Text style={[styles.metaLabel, { color: colors.mutedForeground }]}>설명</Text>
                <Text style={[styles.metaValue, { color: colors.foreground }]}>{description}</Text>
              </View>
            ) : null}

            {tags.length > 0 ? (
              <View style={[styles.metaCard, { backgroundColor: colors.card }]}>
                <Text style={[styles.metaLabel, { color: colors.mutedForeground }]}>태그</Text>
                <View style={styles.tagRow}>
                  {tags.map((tag) => (
                    <View key={tag} style={[styles.tag, { backgroundColor: colors.muted }]}>
                      <Text style={[styles.tagText, { color: colors.foreground }]}>{tag}</Text>
                    </View>
                  ))}
                </View>
              </View>
            ) : null}

            {textInImage ? (
              <View style={[styles.metaCard, { backgroundColor: colors.card }]}>
                <Text style={[styles.metaLabel, { color: colors.mutedForeground }]}>이미지 속 텍스트</Text>
                <Text style={[styles.metaValue, { color: colors.foreground }]}>{textInImage}</Text>
              </View>
            ) : null}

            {photo.locationName ? (
              <View style={[styles.metaCard, { backgroundColor: colors.card }]}>
                <Text style={[styles.metaLabel, { color: colors.mutedForeground }]}>위치</Text>
                <Text style={[styles.metaValue, { color: colors.foreground }]}>{photo.locationName}</Text>
              </View>
            ) : null}
          </View>
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

function PhotoTile({ photo, onPress }: { photo: Photo; onPress: () => void }) {
  const colors = useColors();
  const topKeyword =
    photo.geminiAnalysis?.tags?.[0] ?? photo.searchKeywords?.[0] ?? null;

  return (
    <TouchableOpacity onPress={onPress} style={styles.tile} activeOpacity={0.8}>
      <Image
        source={{ uri: photo.storageUrl }}
        style={[styles.tileImage, { backgroundColor: colors.muted }]}
        contentFit="cover"
        transition={150}
      />
      {topKeyword ? (
        <View style={[styles.tileOverlay, { backgroundColor: "rgba(0,0,0,0.45)" }]}>
          <Text style={styles.tileLabel} numberOfLines={1}>
            {topKeyword}
          </Text>
        </View>
      ) : null}
    </TouchableOpacity>
  );
}

export default function GalleryScreen() {
  const colors = useColors();
  const [selectedPhoto, setSelectedPhoto] = useState<Photo | null>(null);

  const { data, isLoading, isError, refetch, isRefetching } = useQuery({
    queryKey: ["photos"],
    queryFn: () =>
      apiFetch<{ photos: Photo[] }>("/photos?limit=200"),
  });

  const photos = data?.photos ?? [];

  const renderItem = useCallback(
    ({ item }: { item: Photo }) => (
      <PhotoTile photo={item} onPress={() => setSelectedPhoto(item)} />
    ),
    [],
  );

  const keyExtractor = useCallback((item: Photo) => item.id, []);

  if (isLoading) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <ActivityIndicator size="large" color={colors.primary} />
        <Text style={[styles.loadingText, { color: colors.mutedForeground }]}>
          사진 불러오는 중...
        </Text>
      </View>
    );
  }

  if (isError) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <Text style={[styles.errorText, { color: colors.destructive }]}>
          사진을 불러올 수 없습니다.
        </Text>
        <TouchableOpacity
          onPress={() => refetch()}
          style={[styles.retryBtn, { backgroundColor: colors.primary }]}
        >
          <Text style={[styles.retryBtnText, { color: colors.primaryForeground }]}>
            다시 시도
          </Text>
        </TouchableOpacity>
      </View>
    );
  }

  if (photos.length === 0) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <Text style={[styles.emptyIcon]}>📷</Text>
        <Text style={[styles.emptyTitle, { color: colors.foreground }]}>
          사진이 없습니다
        </Text>
        <Text style={[styles.emptyDesc, { color: colors.mutedForeground }]}>
          사진을 업로드하면 여기에 표시됩니다.
        </Text>
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <FlatList
        data={photos}
        renderItem={renderItem}
        keyExtractor={keyExtractor}
        numColumns={COLUMNS}
        contentContainerStyle={styles.grid}
        columnWrapperStyle={styles.row}
        refreshControl={
          <RefreshControl
            refreshing={isRefetching}
            onRefresh={refetch}
            tintColor={colors.primary}
          />
        }
        ListHeaderComponent={
          <Text style={[styles.photoCount, { color: colors.mutedForeground }]}>
            {photos.length}장
          </Text>
        }
      />

      {selectedPhoto ? (
        <PhotoDetail
          photo={selectedPhoto}
          onClose={() => setSelectedPhoto(null)}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  centered: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12 },
  grid: { padding: GAP },
  row: { gap: GAP, marginBottom: GAP },
  tile: {
    width: itemSize,
    height: itemSize,
    borderRadius: 4,
    overflow: "hidden",
    position: "relative",
  },
  tileImage: { width: "100%", height: "100%" },
  tileOverlay: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    paddingHorizontal: 4,
    paddingVertical: 3,
  },
  tileLabel: { color: "#fff", fontSize: 10, fontWeight: "600" },
  loadingText: { fontSize: 14, marginTop: 8 },
  errorText: { fontSize: 14, marginBottom: 12 },
  retryBtn: { paddingHorizontal: 20, paddingVertical: 10, borderRadius: 8 },
  retryBtnText: { fontWeight: "600", fontSize: 14 },
  emptyIcon: { fontSize: 48, marginBottom: 8 },
  emptyTitle: { fontSize: 18, fontWeight: "700" },
  emptyDesc: { fontSize: 14, textAlign: "center", paddingHorizontal: 32 },
  photoCount: { fontSize: 12, paddingHorizontal: 8, paddingBottom: 4 },
  // Modal styles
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
  modalImage: { width: "100%", height: 360 },
  modalBody: { padding: 16, gap: 12 },
  metaCard: { borderRadius: 10, padding: 12, gap: 6 },
  metaLabel: { fontSize: 11, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.5 },
  metaValue: { fontSize: 14, lineHeight: 20 },
  tagRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  tag: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 100 },
  tagText: { fontSize: 12, fontWeight: "500" },
});
