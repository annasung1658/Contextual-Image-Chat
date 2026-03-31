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
const GAP = 8;
const H_PADDING = 16;
const screenWidth = Dimensions.get("window").width;
const itemSize = (screenWidth - H_PADDING * 2 - GAP * (COLUMNS - 1)) / COLUMNS;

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

function PhotoTile({ photo, onPress }: { photo: Photo; onPress: () => void }) {
  const topKeyword =
    photo.geminiAnalysis?.tags?.[0] ?? photo.searchKeywords?.[0] ?? null;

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
      <View style={styles.centered}>
        <ActivityIndicator size="large" color="#6366f1" />
        <Text style={styles.loadingText}>사진 불러오는 중...</Text>
      </View>
    );
  }

  if (isError) {
    return (
      <View style={styles.centered}>
        <Text style={styles.errorText}>사진을 불러올 수 없습니다.</Text>
        <TouchableOpacity onPress={() => refetch()} style={styles.retryBtn}>
          <Text style={styles.retryBtnText}>다시 시도</Text>
        </TouchableOpacity>
      </View>
    );
  }

  if (photos.length === 0) {
    return (
      <View style={styles.centered}>
        <Text style={styles.emptyIcon}>📷</Text>
        <Text style={styles.emptyTitle}>사진이 없습니다</Text>
        <Text style={styles.emptyDesc}>사진을 업로드하면 여기에 표시됩니다.</Text>
      </View>
    );
  }

  return (
    <View style={styles.container}>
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
            tintColor="#6366f1"
          />
        }
        ListHeaderComponent={
          <Text style={styles.photoCount}>{photos.length}장</Text>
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
  container: { flex: 1, backgroundColor: "#FFFFFF" },
  centered: {
    flex: 1,
    backgroundColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
  },
  grid: { paddingHorizontal: H_PADDING, paddingTop: 8, paddingBottom: 24 },
  row: { gap: GAP, marginBottom: GAP },
  tile: {
    width: itemSize,
    height: itemSize,
    borderRadius: 18,
    overflow: "hidden",
    position: "relative",
  },
  tileImage: {
    width: "100%",
    height: "100%",
    backgroundColor: "#F3F4F6",
  },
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
  loadingText: { fontSize: 14, marginTop: 8, color: "#9CA3AF" },
  errorText: { fontSize: 14, marginBottom: 12, color: "#EF4444" },
  retryBtn: {
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 100,
    backgroundColor: "#6366f1",
  },
  retryBtnText: { fontWeight: "600", fontSize: 14, color: "#fff" },
  emptyIcon: { fontSize: 48, marginBottom: 8 },
  emptyTitle: { fontSize: 18, fontWeight: "700", color: "#111827" },
  emptyDesc: { fontSize: 14, textAlign: "center", paddingHorizontal: 32, color: "#9CA3AF" },
  photoCount: { fontSize: 12, color: "#9CA3AF", paddingBottom: 10, paddingTop: 4 },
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
