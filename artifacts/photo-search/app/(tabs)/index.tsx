import { Image } from "expo-image";
import { Feather } from "@expo/vector-icons";
import * as ImagePicker from "expo-image-picker";
import * as ImageManipulator from "expo-image-manipulator";
import React, { useCallback, useEffect, useRef, useState } from "react";
import * as MediaLibrary from "expo-media-library";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  ActivityIndicator,
  Alert,
  Dimensions,
  FlatList,
  Keyboard,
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
  Modal,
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
}

interface SearchResult extends Photo {
  similarity: number;
}

interface SearchIntent {
  startDate: string | null;
  endDate: string | null;
  keywords: string[];
  category: string | null;
}

interface SearchResponse {
  query: string;
  intent: SearchIntent;
  results: SearchResult[];
}

interface UploadAsset {
  uri: string;
  fileName?: string | null;
  mimeType?: string | null;
  width?: number;
  height?: number;
}
/* ─── constants ──────────────────────────────────────── */
const COLUMNS = 3;
const GAP = 8;
const H_PAD = 16;
const { width: W } = Dimensions.get("window");
const TILE = (W - H_PAD * 2 - GAP * (COLUMNS - 1)) / COLUMNS;
const SEARCH_BAR_H = 72;
const UPLOADED_ASSET_IDS_KEY = "uploaded_gallery_asset_ids_v1";
const GALLERY_SYNC_ENABLED_KEY = "gallery_sync_enabled_v1";
const GALLERY_PAGE_SIZE = 30;
const GALLERY_SYNC_TEST_LIMIT = 10;

/* ─── helpers ────────────────────────────────────────── */
function formatDate(iso: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, "0")}.${String(d.getDate()).padStart(2, "0")}`;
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

/* ─── Main Screen ────────────────────────────────────── */
export default function GalleryScreen() {
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const inputRef = useRef<TextInput>(null);

  const [selectedPhoto, setSelectedPhoto] = useState<Photo | null>(null);
  const [query, setQuery] = useState("");
  const [searchResponse, setSearchResponse] = useState<SearchResponse | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [isSyncingGallery, setIsSyncingGallery] = useState(false);
  const [syncProgress, setSyncProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  /* last-known-good photo list — never cleared by a failed refetch */
  const [localPhotos, setLocalPhotos] = useState<Photo[]>([]);
  /* keyboard offset for Android — moves search bar above keyboard */
  const [keyboardOffset, setKeyboardOffset] = useState(0);

  useEffect(() => {
    const showEvent = Platform.OS === "android" ? "keyboardDidShow" : "keyboardWillShow";
    const hideEvent = Platform.OS === "android" ? "keyboardDidHide" : "keyboardWillHide";
    const showSub = Keyboard.addListener(showEvent, (e) => {
      setKeyboardOffset(e.endCoordinates.height);
    });
    const hideSub = Keyboard.addListener(hideEvent, () => {
      setKeyboardOffset(0);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  const isSearchMode = searchResponse !== null || isSearching;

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

  /* sync to local state only on successful response */
  useEffect(() => {
    if (data?.photos) {
      setLocalPhotos(data.photos);
    }
  }, [data]);

  const allPhotos = localPhotos;
  const searchResults: SearchResult[] = searchResponse?.results ?? [];
  const displayPhotos: Photo[] = isSearchMode ? searchResults : allPhotos;

  /* ── compress image before upload (max 1920px wide, 72% quality) ── */
  const compressImage = useCallback(async (
    asset: UploadAsset,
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
  }, []);

  const uploadOneAsset = useCallback(
    async (asset: UploadAsset) => {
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
      const uploadRes = await fetch(uploadUrl, {
        method: "POST",
        headers: { "x-api-key": API_KEY, "x-user-id": USER_ID },
        body: formData,
      });

      if (!uploadRes.ok) {
        const body = await uploadRes.text();
        throw new Error(body);
      }
    },
    [compressImage],
  );

  const getUploadedAssetIds = useCallback(async () => {
    const raw = await AsyncStorage.getItem(UPLOADED_ASSET_IDS_KEY);
    if (!raw) return new Set<string>();

    try {
      return new Set<string>(JSON.parse(raw));
    } catch {
      return new Set<string>();
    }
  }, []);

  const saveUploadedAssetIds = useCallback(async (ids: Set<string>) => {
    await AsyncStorage.setItem(
      UPLOADED_ASSET_IDS_KEY,
      JSON.stringify(Array.from(ids)),
    );
  }, []);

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
        await uploadOneAsset(asset);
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
            queryClient.invalidateQueries({ queryKey: ["photos"] }).catch(() => { });
          },
        },
      ]);
    } else {
      Alert.alert("오류", "업로드에 실패했습니다. 다시 시도해 주세요.");
    }
  }, [queryClient, uploadOneAsset]);

  const syncGalleryPhotos = useCallback(
    async ({ silent = false }: { silent?: boolean } = {}) => {
      if (Platform.OS === "web") return;

      const permission = await MediaLibrary.requestPermissionsAsync(false, ["photo"]);

      if (!permission.granted) {
        if (!silent) {
          Alert.alert("권한 필요", "갤러리 자동 동기화를 위해 사진 접근 권한이 필요합니다.");
        }
        return;
      }

      setIsSyncingGallery(true);
      setSyncProgress({ done: 0, total: 0 });

      const uploadedIds = await getUploadedAssetIds();

      let after: string | undefined;
      let totalFound = 0;
      let successCount = 0;
      let failCount = 0;
      let reachedTestLimit = false;

      try {
        while (true) {
          const page = await MediaLibrary.getAssetsAsync({
            mediaType: MediaLibrary.MediaType.photo,
            first: GALLERY_PAGE_SIZE,
            after,
            sortBy: [MediaLibrary.SortBy.creationTime],
          });

          const remainingCount =
  GALLERY_SYNC_TEST_LIMIT - successCount - failCount;

const newAssets = page.assets
  .filter((asset) => !uploadedIds.has(asset.id))
  .slice(0, Math.max(remainingCount, 0));

if (successCount + failCount + newAssets.length >= GALLERY_SYNC_TEST_LIMIT) {
  reachedTestLimit = true;
}
          totalFound += newAssets.length;
          setSyncProgress((prev) => ({
            done: prev?.done ?? 0,
            total: totalFound,
          }));

          for (const asset of newAssets) {
            try {
              const info = await MediaLibrary.getAssetInfoAsync(asset.id);
              const uri = info.localUri ?? asset.uri;

              if (!uri) {
                throw new Error("사진 파일 경로를 찾을 수 없습니다.");
              }

              await uploadOneAsset({
                uri,
                fileName: asset.filename ?? `photo_${asset.id}.jpg`,
                mimeType: "image/jpeg",
                width: asset.width,
                height: asset.height,
              });

              uploadedIds.add(asset.id);
              await saveUploadedAssetIds(uploadedIds);

              successCount++;
              setSyncProgress({
                done: successCount + failCount,
                total: totalFound,
              });
            } catch (err) {
              console.error("[Gallery Sync] upload failed:", err);
              failCount++;
              setSyncProgress({
                done: successCount + failCount,
                total: totalFound,
              });
            }
          }

          if (reachedTestLimit || !page.hasNextPage || !page.endCursor) break;
after = page.endCursor;
        }

        await AsyncStorage.setItem(GALLERY_SYNC_ENABLED_KEY, "true");
        await queryClient.invalidateQueries({ queryKey: ["photos"] });

        if (!silent) {
          Alert.alert(
            "갤러리 동기화 완료",
            failCount > 0
              ? `${successCount}장 업로드 완료, ${failCount}장 실패했습니다.`
              : `${successCount}장 업로드 완료했습니다. 현재 테스트 제한은 ${GALLERY_SYNC_TEST_LIMIT}장입니다.`,
          );
        }
      } finally {
        setIsSyncingGallery(false);
        setSyncProgress(null);
      }
    },
    [getUploadedAssetIds, saveUploadedAssetIds, uploadOneAsset, queryClient],
  );

  useEffect(() => {
    if (Platform.OS === "web") return;

    let subscription: { remove: () => void } | null = null;

    const setupAutoSync = async () => {
      const enabled = await AsyncStorage.getItem(GALLERY_SYNC_ENABLED_KEY);

      if (enabled === "true") {
        syncGalleryPhotos({ silent: true }).catch((err) => {
          console.error("[Gallery Sync] initial auto sync failed:", err);
        });

        subscription = MediaLibrary.addListener(() => {
          syncGalleryPhotos({ silent: true }).catch((err) => {
            console.error("[Gallery Sync] listener auto sync failed:", err);
          });
        });
      }
    };

    setupAutoSync();

    return () => {
      subscription?.remove();
    };
  }, [syncGalleryPhotos]);

  /* search */
  const handleSearch = useCallback(async () => {
    if (!query.trim()) return;
    Keyboard.dismiss();
    setIsSearching(true);
    setSearchError(null);
    setSearchResponse(null);
    try {
      const searchData = await apiFetch<SearchResponse>("/search", {
        method: "POST",
        body: JSON.stringify({
          query: query.trim(),
          userId: "ec92dd11-97fc-4993-8595-0bc1deb64472",
        }),
      });
      setSearchResponse(searchData);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : "검색 중 오류가 발생했습니다.");
    } finally {
      setIsSearching(false);
    }
  }, [query]);

  const handleClear = useCallback(() => {
    setQuery("");
    setSearchResponse(null);
    setSearchError(null);
  }, []);

  /* render tile */
  const renderItem = useCallback(
    ({ item }: { item: Photo }) => (
      <PhotoTile photo={item} onPress={() => setSelectedPhoto(item)} />
    ),
    [],
  );
  const keyExtractor = useCallback((item: Photo) => item.id, []);

  /* ─── header (pinned, custom) */
  const ListHeader = (
    <View style={styles.listHeader}>
      {isSearchMode ? (
        <View style={styles.headerRow}>
          <Text style={styles.searchResultLabel}>
            {isSearching
              ? "AI가 검색 중..."
              : searchError
                ? "검색 오류"
                : `'${searchResponse?.query}' 결과 ${searchResults.length}장`}
          </Text>
          <TouchableOpacity onPress={handleClear} style={styles.clearBtn}>
            <Text style={styles.clearBtnText}>전체 보기</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <View style={styles.galleryHeaderBox}>
          <Text style={styles.photoCount}>{allPhotos.length}장</Text>

          {Platform.OS !== "web" ? (
            <TouchableOpacity
              onPress={() => syncGalleryPhotos()}
              style={styles.syncBtn}
              disabled={isSyncingGallery}
            >
              {isSyncingGallery ? (
                <ActivityIndicator size="small" color="#fff" />
              ) : (
                <Feather name="refresh-cw" size={14} color="#fff" />
              )}
              <Text style={styles.syncBtnText}>
                {isSyncingGallery
                  ? syncProgress
                    ? `동기화 중 ${syncProgress.done}/${syncProgress.total}`
                    : "동기화 중"
                  : "갤러리 자동 동기화"}
              </Text>
            </TouchableOpacity>
          ) : null}
        </View>
      )}
    </View>
  );

  /* ─── empty / loading states */
  const ListEmpty = isSearching ? (
    <View style={styles.stateBox}>
      <ActivityIndicator size="large" color="#6366f1" />
      <Text style={styles.stateText}>AI가 의도를 분석하고 사진을 검색하는 중...</Text>
    </View>
  ) : searchError ? (
    <View style={styles.stateBox}>
      <Text style={styles.errorText}>{searchError}</Text>
      <TouchableOpacity onPress={handleSearch} style={styles.retryBtn}>
        <Text style={styles.retryBtnText}>다시 시도</Text>
      </TouchableOpacity>
    </View>
  ) : isSearchMode ? (
    <View style={styles.stateBox}>
      <Text style={styles.emptyIcon}>🔍</Text>
      <Text style={styles.emptyTitle}>결과가 없습니다</Text>
      <Text style={styles.emptyDesc}>다른 검색어로 시도해 보세요.</Text>
    </View>
  ) : isLoading ? (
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
      <Text style={styles.emptyTitle}>사진이 없습니다</Text>
      <Text style={styles.emptyDesc}>사진을 업로드하면 여기에 표시됩니다.</Text>
    </View>
  );

  const searchBarBottom = keyboardOffset > 0 ? keyboardOffset : 0;
  const searchBarPadBottom = keyboardOffset > 0 ? 8 : insets.bottom + 8;
  const bottomPad = SEARCH_BAR_H + (keyboardOffset > 0 ? keyboardOffset : insets.bottom);

  return (
    <View style={styles.root}>
      <StatusBar barStyle="dark-content" />

      {/* ── nav header ── */}
      <View style={[styles.navHeader, { paddingTop: insets.top }]}>
        <Text style={styles.navTitle}>갤러리</Text>
      </View>

      {/* ── photo grid ── */}
      <FlatList
        data={displayPhotos}
        renderItem={renderItem}
        keyExtractor={keyExtractor}
        numColumns={COLUMNS}
        contentContainerStyle={[styles.grid, { paddingBottom: bottomPad + 16 }]}
        columnWrapperStyle={styles.row}
        refreshControl={
          !isSearchMode ? (
            <RefreshControl
              refreshing={isRefetching}
              onRefresh={refetch}
              tintColor="#6366f1"
            />
          ) : undefined
        }
        ListHeaderComponent={ListHeader}
        ListEmptyComponent={ListEmpty}
      />

      {/* ── FAB upload button ── */}
      <TouchableOpacity
        onPress={handleUpload}
        style={[styles.fab, { bottom: searchBarBottom + SEARCH_BAR_H + 12 }]}
        disabled={isUploading}
        activeOpacity={0.85}
      >
        {isUploading ? (
          <ActivityIndicator size="small" color="#fff" />
        ) : (
          <Feather name="plus" size={24} color="#fff" />
        )}
      </TouchableOpacity>

      {/* ── bottom search bar — floats above keyboard ── */}
      <View style={[styles.searchBar, { bottom: searchBarBottom, paddingBottom: searchBarPadBottom }]}>
        <View style={styles.separator} />
        <View style={styles.searchRow}>
          <Text style={styles.sparkle}>✦</Text>
          <TextInput
            ref={inputRef}
            style={styles.searchInput}
            placeholder="Gemini에게 추억을 물어보세요"
            placeholderTextColor="#A5B4FC"
            value={query}
            onChangeText={setQuery}
            onSubmitEditing={handleSearch}
            returnKeyType="search"
            autoCorrect={false}
          />
          {query.length > 0 && (
            <TouchableOpacity onPress={handleClear} style={styles.clearIconBtn}>
              <Feather name="x" size={14} color="#9CA3AF" />
            </TouchableOpacity>
          )}
          <TouchableOpacity
            onPress={handleSearch}
            style={[styles.searchBtn, { opacity: isSearching || !query.trim() ? 0.45 : 1 }]}
            disabled={isSearching || !query.trim()}
          >
            {isSearching ? (
              <ActivityIndicator size="small" color="#fff" />
            ) : (
              <Feather name="search" size={16} color="#fff" />
            )}
          </TouchableOpacity>
        </View>
      </View>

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
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  searchResultLabel: { fontSize: 13, color: "#6366f1", fontWeight: "600" },
  clearBtn: {
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 100,
    backgroundColor: "#EEF2FF",
  },
  clearBtnText: { fontSize: 12, fontWeight: "600", color: "#6366f1" },
  photoCount: { fontSize: 12, color: "#9CA3AF" },

  galleryHeaderBox: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  syncBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 100,
    backgroundColor: "#6366f1",
  },
  syncBtnText: {
    fontSize: 12,
    fontWeight: "700",
    color: "#fff",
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

  /* ── FAB ── */
  fab: {
    position: "absolute",
    right: 20,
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

  /* ── search bar ── */
  searchBar: {
    position: "absolute",
    left: 0,
    right: 0,
    backgroundColor: "#FFFFFF",
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: "#E5E7EB",
    marginBottom: 10,
  },
  searchRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: H_PAD,
    gap: 8,
  },
  sparkle: {
    fontSize: 18,
    color: "#818CF8",
    marginRight: 2,
  },
  searchInput: {
    flex: 1,
    height: 44,
    fontSize: 15,
    color: "#1F2937",
  },
  clearIconBtn: {
    padding: 4,
  },
  searchBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "#6366f1",
    alignItems: "center",
    justifyContent: "center",
  },

  /* ── modal ── */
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
  tag: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 100, backgroundColor: "#EEF2FF" },
  tagText: { fontSize: 12, fontWeight: "500", color: "#6366f1" },
});
