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
import ChatWidget from "@/components/ChatWidget";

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
interface Folder {
  id: string;
  name: string;
  createdAt: string;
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
function PhotoDetail({
  photo,
  onClose,
  onDelete,
  onToggleFavorite,
}: {
  photo: Photo;
  onClose: () => void;
  onDelete: (photo: Photo) => void;
  onToggleFavorite: (photo: Photo) => void;
}) {
  const insets = useSafeAreaInsets();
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
          <View style={styles.modalActions}>
  <TouchableOpacity onPress={() => onToggleFavorite(photo)} style={styles.iconBtn}>
    <Feather
      name="heart"
      size={20}
      color={photo.isFavorite ? "#EF4444" : "#9CA3AF"}
    />
  </TouchableOpacity>

  <TouchableOpacity onPress={() => onDelete(photo)} style={styles.iconBtn}>
    <Feather name="trash-2" size={20} color="#EF4444" />
  </TouchableOpacity>
</View>
        </View>

        <ScrollView
          contentContainerStyle={{
            paddingBottom: 120,
          }}
        >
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

        {/* Chat overlay inside detail modal */}
        <ChatWidget
          apiBaseUrl={API_BASE_URL}
          apiKey={API_KEY}
          userId={USER_ID}
          photoId={photo.id}
          variant="embedded"
          bottomOffset={16 + insets.bottom}
          rightOffset={16}
        />
      </SafeAreaView>
    </Modal>
  );
}

/* ─── PhotoTile ──────────────────────────────────────── */
function PhotoTile({
  photo,
  onPress,
  selected,
}: {
  photo: Photo;
  onPress: () => void;
  selected: boolean;
}) {
  const topKeyword = photo.geminiAnalysis?.tags?.[0] ?? photo.searchKeywords?.[0] ?? null;

  return (
    <TouchableOpacity onPress={onPress} style={styles.tile} activeOpacity={0.88}>
      <Image
        source={{ uri: photo.storageUrl }}
        style={styles.tileImage}
        contentFit="cover"
        transition={200}
      />
      {selected ? (
  <View style={styles.selectedBadge}>
    <Feather name="check" size={16} color="#FFFFFF" />
  </View>
) : null}
      {photo.isFavorite ? (
  <View style={styles.favoriteBadge}>
    <Feather name="heart" size={13} color="#EF4444" />
  </View>
) : null}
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
const [selectionMode, setSelectionMode] = useState(false);
const [selectedPhotoIds, setSelectedPhotoIds] = useState<Set<string>>(new Set());
const [folderName, setFolderName] = useState("");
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
  const [activeFolder, setActiveFolder] = useState<Folder | null>(null);
const [editingFolder, setEditingFolder] = useState<Folder | null>(null);
const [editingFolderName, setEditingFolderName] = useState("");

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
const { data: foldersData } = useQuery({
  queryKey: ["folders"],
  queryFn: async () => {
    return apiFetch<{ folders: Folder[] }>("/folders");
  },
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
  setActiveFolder(null);
  setSelectionMode(false);
  setSelectedPhotoIds(new Set());
}, [data]);
const togglePhotoSelection = useCallback((photoId: string) => {
  setSelectedPhotoIds((prev) => {
    const next = new Set(prev);

    if (next.has(photoId)) {
      next.delete(photoId);
    } else {
      next.add(photoId);
    }

    return next;
  });
}, []);
const handleCreateFolder = useCallback(async () => {
  const name = folderName.trim();

  if (!name) {
    Alert.alert("폴더 이름 필요", "폴더 이름을 입력해 주세요.");
    return;
  }

  const photoIds = Array.from(selectedPhotoIds);

  if (photoIds.length === 0) {
    Alert.alert("사진 선택 필요", "폴더에 넣을 사진을 선택해 주세요.");
    return;
  }

  try {
    await apiFetch("/folders", {
  method: "POST",
  body: JSON.stringify({
    name,
    photoIds,
  }),
});

    Alert.alert("폴더 생성 완료", `"${name}" 폴더를 만들었습니다.`);

    setFolderName("");
    setSelectedPhotoIds(new Set());
    setSelectionMode(false);

    queryClient.invalidateQueries({ queryKey: ["folders"] }).catch(() => {});
  } catch (err) {
    console.error("[Folder] create failed:", err);
    Alert.alert("폴더 생성 실패", "폴더를 만들지 못했습니다.");
  }
}, [folderName, selectedPhotoIds, queryClient]);
const handleDeleteSelectedPhotos = useCallback(async () => {
  const photoIds = Array.from(selectedPhotoIds);

  if (photoIds.length === 0) {
    if (Platform.OS === "web") {
      window.alert("삭제할 사진을 선택해 주세요.");
    } else {
      Alert.alert("사진 선택 필요", "삭제할 사진을 선택해 주세요.");
    }
    return;
  }

  const ok =
    Platform.OS === "web"
      ? window.confirm(`선택한 사진 ${photoIds.length}장을 삭제할까요?`)
      : true;

  if (!ok) return;

  const runDelete = async () => {
    try {
      console.log("[Delete selected] start", photoIds);

      await Promise.all(
        photoIds.map((photoId) =>
          apiFetch(`/photos/${photoId}`, {
            method: "DELETE",
          }),
        ),
      );

      console.log("[Delete selected] success", photoIds);

      setLocalPhotos((prev) =>
        prev.filter((photo) => !photoIds.includes(photo.id)),
      );

      setSelectedPhotoIds(new Set());
      setSelectionMode(false);
      setFolderName("");

      queryClient.invalidateQueries({ queryKey: ["photos"] }).catch(() => {});
      queryClient.invalidateQueries({ queryKey: ["folders"] }).catch(() => {});

      if (Platform.OS === "web") {
        window.alert("선택한 사진을 삭제했습니다.");
      } else {
        Alert.alert("삭제 완료", "선택한 사진을 삭제했습니다.");
      }
    } catch (err) {
      console.error("[Delete selected] failed:", err);

      if (Platform.OS === "web") {
        window.alert("선택한 사진을 삭제하지 못했습니다. 콘솔을 확인해 주세요.");
      } else {
        Alert.alert("삭제 실패", "선택한 사진을 삭제하지 못했습니다.");
      }
    }
  };

  if (Platform.OS !== "web") {
    Alert.alert(
      "사진 삭제",
      `선택한 사진 ${photoIds.length}장을 삭제할까요?`,
      [
        { text: "취소", style: "cancel" },
        {
          text: "삭제",
          style: "destructive",
          onPress: runDelete,
        },
      ],
    );
    return;
  }

  await runDelete();
}, [selectedPhotoIds, queryClient]);
const handleFavoriteSelectedPhotos = useCallback(async () => {
  const photoIds = Array.from(selectedPhotoIds);

  if (photoIds.length === 0) {
    if (Platform.OS === "web") {
      window.alert("즐겨찾기할 사진을 선택해 주세요.");
    } else {
      Alert.alert("사진 선택 필요", "즐겨찾기할 사진을 선택해 주세요.");
    }
    return;
  }

  const photosToFavorite = localPhotos.filter(
    (photo) => selectedPhotoIds.has(photo.id) && !photo.isFavorite,
  );

  if (photosToFavorite.length === 0) {
    if (Platform.OS === "web") {
      window.alert("선택한 사진은 이미 모두 즐겨찾기 되어 있습니다.");
    } else {
      Alert.alert("알림", "선택한 사진은 이미 모두 즐겨찾기 되어 있습니다.");
    }
    return;
  }

  try {
    console.log(
      "[Favorite selected] start",
      photosToFavorite.map((photo) => photo.id),
    );
console.log("[Favorite selected] userId", USER_ID);
console.log("[Favorite selected] apiBaseUrl", API_BASE_URL);
    await Promise.all(
      photosToFavorite.map((photo) =>
        apiFetch(`/photos/${photo.id}/favorite`, {
  method: "POST",
}),
      ),
    );

    console.log("[Favorite selected] success");

    const favoriteIdSet = new Set(photosToFavorite.map((photo) => photo.id));

    setLocalPhotos((prev) =>
      prev.map((photo) =>
        favoriteIdSet.has(photo.id)
          ? { ...photo, isFavorite: true }
          : photo,
      ),
    );

    setSelectedPhoto((prev) =>
      prev && favoriteIdSet.has(prev.id)
        ? { ...prev, isFavorite: true }
        : prev,
    );

    setSelectedPhotoIds(new Set());
    setSelectionMode(false);
    setFolderName("");

    queryClient.invalidateQueries({ queryKey: ["photos"] }).catch(() => {});

    if (Platform.OS === "web") {
      window.alert("선택한 사진을 즐겨찾기에 추가했습니다.");
    } else {
      Alert.alert("즐겨찾기 완료", "선택한 사진을 즐겨찾기에 추가했습니다.");
    }
  } catch (err) {
  console.error("[Favorite selected] failed:", err);

  const message = err instanceof Error ? err.message : String(err);

  if (Platform.OS === "web") {
    window.alert(`즐겨찾기하지 못했습니다.\n${message}`);
  } else {
    Alert.alert("즐겨찾기 실패", message);
  }
}
}, [localPhotos, selectedPhotoIds, queryClient]);
const handleOpenFavoritesFolder = useCallback(() => {
  const sourcePhotos = data?.photos ?? localPhotos;
  const favoritePhotos = sourcePhotos.filter((photo) => photo.isFavorite);

  setLocalPhotos(favoritePhotos);
  setIsFiltered(true);
  setActiveFolder(null);
  setSelectionMode(false);
  setSelectedPhotoIds(new Set());
}, [data, localPhotos]);
const handleOpenFolder = useCallback(
  async (folder: Folder) => {
    try {
      const result = await apiFetch<{ folder: Folder; photos: Photo[] }>(
        `/folders/${folder.id}/photos`,
      );

      setLocalPhotos(result.photos);
      setIsFiltered(true);
      setActiveFolder(result.folder);
      setSelectionMode(false);
      setSelectedPhotoIds(new Set());
    } catch (err) {
      console.error("[Folder] load failed:", err);
      Alert.alert("폴더 오류", "폴더 사진을 불러오지 못했습니다.");
    }
  },
  [],
);
const handleAddSelectedPhotosToFolder = useCallback(
  async (folder: Folder) => {
    const photoIds = Array.from(selectedPhotoIds);

    if (photoIds.length === 0) {
      Alert.alert("사진 선택 필요", "폴더에 추가할 사진을 선택해 주세요.");
      return;
    }

    try {
      await apiFetch(`/folders/${folder.id}/photos`, {
        method: "POST",
        body: JSON.stringify({
          photoIds,
        }),
      });

      Alert.alert("추가 완료", `"${folder.name}" 폴더에 사진을 추가했습니다.`);

      setSelectedPhotoIds(new Set());
      setSelectionMode(false);
      setFolderName("");

      queryClient.invalidateQueries({ queryKey: ["folders"] }).catch(() => {});
    } catch (err) {
      console.error("[Folder] add photos failed:", err);
      Alert.alert("추가 실패", "기존 폴더에 사진을 추가하지 못했습니다.");
    }
  },
  [selectedPhotoIds, queryClient],
);
const handleRenameFolder = useCallback(async () => {
  if (!editingFolder) return;

  const name = editingFolderName.trim();

  if (!name) {
    Alert.alert("폴더 이름 필요", "새 폴더 이름을 입력해 주세요.");
    return;
  }

  try {
    const result = await apiFetch<{ folder: Folder }>(
      `/folders/${editingFolder.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({
          name,
        }),
      },
    );

    setEditingFolder(null);
    setEditingFolderName("");

    if (activeFolder?.id === editingFolder.id) {
      setActiveFolder(result.folder);
    }

    queryClient.invalidateQueries({ queryKey: ["folders"] }).catch(() => {});

    Alert.alert("수정 완료", "폴더 이름을 수정했습니다.");
  } catch (err) {
    console.error("[Folder] rename failed:", err);
    Alert.alert("수정 실패", "폴더 이름을 수정하지 못했습니다.");
  }
}, [editingFolder, editingFolderName, activeFolder, queryClient]);
const handleDeleteFolder = useCallback(
  async (folder: Folder) => {
    const runDelete = async () => {
      try {
        await apiFetch(`/folders/${folder.id}`, {
          method: "DELETE",
        });

        if (activeFolder?.id === folder.id) {
          restoreAllPhotos();
        }

        queryClient.invalidateQueries({ queryKey: ["folders"] }).catch(() => {});

        Alert.alert("삭제 완료", `"${folder.name}" 폴더를 삭제했습니다.`);
      } catch (err) {
        console.error("[Folder] delete failed:", err);
        Alert.alert("삭제 실패", "폴더를 삭제하지 못했습니다.");
      }
    };

    if (Platform.OS === "web") {
      const ok = window.confirm(`"${folder.name}" 폴더를 삭제할까요?`);
      if (!ok) return;
      await runDelete();
      return;
    }

    Alert.alert("폴더 삭제", `"${folder.name}" 폴더를 삭제할까요?`, [
      { text: "취소", style: "cancel" },
      {
        text: "삭제",
        style: "destructive",
        onPress: runDelete,
      },
    ]);
  },
  [activeFolder, restoreAllPhotos, queryClient],
);
const handleRemoveSelectedPhotosFromFolder = useCallback(async () => {
  if (!activeFolder) {
    Alert.alert("폴더 선택 필요", "먼저 폴더를 열어 주세요.");
    return;
  }

  const photoIds = Array.from(selectedPhotoIds);

  if (photoIds.length === 0) {
    Alert.alert("사진 선택 필요", "폴더에서 제거할 사진을 선택해 주세요.");
    return;
  }

  const runRemove = async () => {
    try {
      await apiFetch(`/folders/${activeFolder.id}/photos`, {
        method: "DELETE",
        body: JSON.stringify({
          photoIds,
        }),
      });

      setLocalPhotos((prev) =>
        prev.filter((photo) => !photoIds.includes(photo.id)),
      );

      setSelectedPhotoIds(new Set());
      setSelectionMode(false);

      Alert.alert("제거 완료", "선택한 사진을 폴더에서 제거했습니다.");
    } catch (err) {
      console.error("[Folder] remove photos failed:", err);
      Alert.alert("제거 실패", "폴더에서 사진을 제거하지 못했습니다.");
    }
  };

  if (Platform.OS === "web") {
    const ok = window.confirm(
      `선택한 사진 ${photoIds.length}장을 이 폴더에서 제거할까요?`,
    );
    if (!ok) return;
    await runRemove();
    return;
  }

  Alert.alert(
    "폴더에서 제거",
    `선택한 사진 ${photoIds.length}장을 이 폴더에서 제거할까요?`,
    [
      { text: "취소", style: "cancel" },
      {
        text: "제거",
        style: "destructive",
        onPress: runRemove,
      },
    ],
  );
}, [activeFolder, selectedPhotoIds]);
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
const handleToggleFavorite = useCallback(
  async (photo: Photo) => {
    const nextFavorite = !photo.isFavorite;

    setLocalPhotos((prev) =>
      prev.map((item) =>
        item.id === photo.id ? { ...item, isFavorite: nextFavorite } : item,
      ),
    );

    setSelectedPhoto((prev) =>
      prev?.id === photo.id ? { ...prev, isFavorite: nextFavorite } : prev,
    );

    try {
      const result = await apiFetch<{ isFavorite: boolean }>(
  `/photos/${photo.id}/favorite`,
  {
    method: "POST",
  },
);

      setLocalPhotos((prev) =>
        prev.map((item) =>
          item.id === photo.id ? { ...item, isFavorite: result.isFavorite } : item,
        ),
      );

      setSelectedPhoto((prev) =>
        prev?.id === photo.id ? { ...prev, isFavorite: result.isFavorite } : prev,
      );

      queryClient.invalidateQueries({ queryKey: ["photos"] }).catch(() => {});
    } catch (err) {
      console.error("[Favorite] Failed:", err);

      setLocalPhotos((prev) =>
        prev.map((item) =>
          item.id === photo.id ? { ...item, isFavorite: photo.isFavorite } : item,
        ),
      );

      setSelectedPhoto((prev) =>
        prev?.id === photo.id ? { ...prev, isFavorite: photo.isFavorite } : prev,
      );

      Alert.alert("즐겨찾기 실패", "즐겨찾기를 변경하지 못했습니다.");
    }
  },
  [queryClient],
);
const handleDeletePhoto = useCallback(
  async (photo: Photo) => {
    const ok =
      Platform.OS === "web"
        ? window.confirm("이 사진을 삭제할까요?")
        : true;

    if (!ok) return;

    if (Platform.OS !== "web") {
      Alert.alert("사진 삭제", "이 사진을 삭제할까요?", [
        {
          text: "취소",
          style: "cancel",
        },
        {
          text: "삭제",
          style: "destructive",
          onPress: async () => {
            try {
              console.log("[Delete] request start", photo.id);

              await apiFetch(`/photos/${photo.id}`, {
                method: "DELETE",
              });

              console.log("[Delete] success", photo.id);

              setSelectedPhoto(null);
              setLocalPhotos((prev) => prev.filter((item) => item.id !== photo.id));
              queryClient.invalidateQueries({ queryKey: ["photos"] }).catch(() => {});
            } catch (err) {
              console.error("[Delete] Failed:", err);
              Alert.alert("삭제 실패", "사진을 삭제하지 못했습니다. 다시 시도해 주세요.");
            }
          },
        },
      ]);
      return;
    }

    try {
      console.log("[Delete] request start", photo.id);

      await apiFetch(`/photos/${photo.id}`, {
        method: "DELETE",
      });

      console.log("[Delete] success", photo.id);

      setSelectedPhoto(null);
      setLocalPhotos((prev) => prev.filter((item) => item.id !== photo.id));
      queryClient.invalidateQueries({ queryKey: ["photos"] }).catch(() => {});
    } catch (err) {
      console.error("[Delete] Failed:", err);
      window.alert("사진을 삭제하지 못했습니다. 다시 시도해 주세요.");
    }
  },
  [queryClient],
);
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
    <PhotoTile
      photo={item}
      selected={selectedPhotoIds.has(item.id)}
      onPress={() => {
        if (selectionMode) {
          togglePhotoSelection(item.id);
        } else {
          setSelectedPhoto(item);
        }
      }}
    />
  ),
  [selectionMode, selectedPhotoIds, togglePhotoSelection],
);

  const keyExtractor = useCallback((item: Photo) => item.id, []);

  const ListHeader = (
  <View style={styles.listHeader}>
    <View style={styles.listHeaderRow}>
      <Text style={styles.photoCount}>
        {selectionMode
          ? `${selectedPhotoIds.size}장 선택됨`
          : isFiltered
            ? `검색 결과 ${allPhotos.length}장`
            : `${allPhotos.length}장`}
      </Text>

      <View style={styles.headerActions}>
        {isFiltered ? (
          <TouchableOpacity onPress={restoreAllPhotos} style={styles.resetBtn}>
            <Text style={styles.resetBtnText}>전체 보기</Text>
          </TouchableOpacity>
        ) : null}

        <TouchableOpacity
          onPress={() => {
            setSelectionMode((prev) => !prev);
            setSelectedPhotoIds(new Set());
            setFolderName("");
          }}
          style={styles.resetBtn}
        >
          <Text style={styles.resetBtnText}>{selectionMode ? "취소" : "선택"}</Text>
        </TouchableOpacity>
      </View>
    </View>

    <ScrollView
  horizontal
  showsHorizontalScrollIndicator={false}
  contentContainerStyle={styles.folderRow}
>
  <TouchableOpacity
    style={styles.favoriteFolderChip}
    onPress={handleOpenFavoritesFolder}
  >
    <Feather name="heart" size={14} color="#EF4444" />
    <Text style={styles.favoriteFolderChipText}>즐겨찾기</Text>
  </TouchableOpacity>

  {foldersData?.folders?.map((folder) => (
  <View key={folder.id} style={styles.folderManageChip}>
    <TouchableOpacity
      style={styles.folderChipMain}
      onPress={() => handleOpenFolder(folder)}
      onLongPress={() => {
        setEditingFolder(folder);
        setEditingFolderName(folder.name);
      }}
    >
      <Feather name="folder" size={14} color="#6366f1" />
      <Text style={styles.folderChipText}>{folder.name}</Text>
    </TouchableOpacity>

    <TouchableOpacity
      style={styles.folderSmallIconBtn}
      onPress={() => {
        setEditingFolder(folder);
        setEditingFolderName(folder.name);
      }}
    >
      <Feather name="edit-2" size={12} color="#6366f1" />
    </TouchableOpacity>

    <TouchableOpacity
      style={styles.folderSmallIconBtn}
      onPress={() => handleDeleteFolder(folder)}
    >
      <Feather name="trash-2" size={12} color="#EF4444" />
    </TouchableOpacity>
  </View>
))}
</ScrollView>

    {selectionMode ? (
  <View>
    <View style={styles.folderCreateBox}>
      <TextInput
        style={styles.folderInput}
        placeholder="새 폴더 이름"
        placeholderTextColor="#9CA3AF"
        value={folderName}
        onChangeText={setFolderName}
      />

      <TouchableOpacity
        onPress={handleCreateFolder}
        style={[
          styles.createFolderBtn,
          { opacity: selectedPhotoIds.size === 0 || !folderName.trim() ? 0.45 : 1 },
        ]}
        disabled={selectedPhotoIds.size === 0 || !folderName.trim()}
      >
        <Text style={styles.createFolderBtnText}>폴더 만들기</Text>
      </TouchableOpacity>
    </View>
<View style={styles.selectedActionRow}>
  <TouchableOpacity
    onPress={handleFavoriteSelectedPhotos}
    style={[
      styles.selectedFavoriteBtn,
      { opacity: selectedPhotoIds.size === 0 ? 0.45 : 1 },
    ]}
    disabled={selectedPhotoIds.size === 0}
  >
    <Feather name="heart" size={14} color="#EF4444" />
    <Text style={styles.selectedFavoriteBtnText}>즐겨찾기</Text>
  </TouchableOpacity>

  <TouchableOpacity
    onPress={handleDeleteSelectedPhotos}
    style={[
      styles.selectedDeleteBtn,
      { opacity: selectedPhotoIds.size === 0 ? 0.45 : 1 },
    ]}
    disabled={selectedPhotoIds.size === 0}
  >
    <Feather name="trash-2" size={14} color="#FFFFFF" />
    <Text style={styles.selectedDeleteBtnText}>삭제</Text>
  </TouchableOpacity>
</View>
    {foldersData?.folders?.length ? (
  <ScrollView
    horizontal
    showsHorizontalScrollIndicator={false}
    contentContainerStyle={styles.addToFolderRow}
  >
    {foldersData.folders.map((folder) => (
      <TouchableOpacity
        key={folder.id}
        style={styles.addToFolderBtn}
        onPress={() => handleAddSelectedPhotosToFolder(folder)}
        disabled={selectedPhotoIds.size === 0}
      >
        <Feather name="folder-plus" size={13} color="#6366f1" />
        <Text style={styles.addToFolderBtnText}>{folder.name}에 추가</Text>
      </TouchableOpacity>
    ))}
  </ScrollView>
) : null}

{activeFolder ? (
  <TouchableOpacity
    onPress={handleRemoveSelectedPhotosFromFolder}
    style={[
      styles.removeFromFolderBtn,
      { opacity: selectedPhotoIds.size === 0 ? 0.45 : 1 },
    ]}
    disabled={selectedPhotoIds.size === 0}
  >
    <Feather name="x-circle" size={14} color="#EF4444" />
    <Text style={styles.removeFromFolderBtnText}>
      현재 폴더에서 제거
    </Text>
  </TouchableOpacity>
) : null}
  </View>
) : null}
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
  <PhotoDetail
  photo={selectedPhoto}
  onClose={() => setSelectedPhoto(null)}
  onDelete={handleDeletePhoto}
  onToggleFavorite={handleToggleFavorite}
/>
) : null}
{editingFolder ? (
  <Modal
    visible
    transparent
    animationType="fade"
    onRequestClose={() => {
      setEditingFolder(null);
      setEditingFolderName("");
    }}
  >
    <View style={styles.editFolderOverlay}>
      <View style={styles.editFolderBox}>
        <Text style={styles.editFolderTitle}>폴더 이름 수정</Text>

        <TextInput
          style={styles.editFolderInput}
          value={editingFolderName}
          onChangeText={setEditingFolderName}
          placeholder="새 폴더 이름"
          placeholderTextColor="#9CA3AF"
          autoFocus
        />

        <View style={styles.editFolderActions}>
          <TouchableOpacity
            style={styles.editFolderCancelBtn}
            onPress={() => {
              setEditingFolder(null);
              setEditingFolderName("");
            }}
          >
            <Text style={styles.editFolderCancelText}>취소</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.editFolderSaveBtn}
            onPress={handleRenameFolder}
          >
            <Text style={styles.editFolderSaveText}>저장</Text>
          </TouchableOpacity>
        </View>
      </View>
    </View>
  </Modal>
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
  headerActions: {
  flexDirection: "row",
  alignItems: "center",
  gap: 8,
},
  resetBtnText: {
    fontSize: 12,
    fontWeight: "700",
    color: "#6366f1",
  },
  folderManageChip: {
  flexDirection: "row",
  alignItems: "center",
  borderRadius: 999,
  backgroundColor: "#EEF2FF",
  overflow: "hidden",
},

folderChipMain: {
  flexDirection: "row",
  alignItems: "center",
  gap: 6,
  paddingLeft: 12,
  paddingRight: 8,
  paddingVertical: 8,
},

folderSmallIconBtn: {
  width: 30,
  height: 34,
  alignItems: "center",
  justifyContent: "center",
},

addToFolderRow: {
  marginTop: 8,
  gap: 8,
},

addToFolderBtn: {
  flexDirection: "row",
  alignItems: "center",
  gap: 6,
  paddingHorizontal: 12,
  paddingVertical: 8,
  borderRadius: 999,
  backgroundColor: "#EEF2FF",
},

addToFolderBtnText: {
  fontSize: 12,
  fontWeight: "700",
  color: "#6366f1",
},

removeFromFolderBtn: {
  marginTop: 8,
  height: 40,
  borderRadius: 12,
  backgroundColor: "#FEE2E2",
  alignItems: "center",
  justifyContent: "center",
  flexDirection: "row",
  gap: 6,
},

removeFromFolderBtnText: {
  fontSize: 13,
  fontWeight: "700",
  color: "#EF4444",
},

editFolderOverlay: {
  flex: 1,
  backgroundColor: "rgba(0,0,0,0.35)",
  alignItems: "center",
  justifyContent: "center",
  padding: 24,
},

editFolderBox: {
  width: "100%",
  maxWidth: 360,
  borderRadius: 20,
  backgroundColor: "#FFFFFF",
  padding: 18,
},

editFolderTitle: {
  fontSize: 18,
  fontWeight: "700",
  color: "#111827",
  marginBottom: 12,
},

editFolderInput: {
  height: 44,
  borderRadius: 12,
  borderWidth: 1,
  borderColor: "#D1D5DB",
  paddingHorizontal: 12,
  fontSize: 14,
  color: "#111827",
},

editFolderActions: {
  marginTop: 14,
  flexDirection: "row",
  justifyContent: "flex-end",
  gap: 8,
},

editFolderCancelBtn: {
  height: 38,
  paddingHorizontal: 14,
  borderRadius: 10,
  backgroundColor: "#F3F4F6",
  alignItems: "center",
  justifyContent: "center",
},

editFolderCancelText: {
  fontSize: 13,
  fontWeight: "700",
  color: "#4B5563",
},

editFolderSaveBtn: {
  height: 38,
  paddingHorizontal: 14,
  borderRadius: 10,
  backgroundColor: "#6366f1",
  alignItems: "center",
  justifyContent: "center",
},

editFolderSaveText: {
  fontSize: 13,
  fontWeight: "700",
  color: "#FFFFFF",
},
folderCreateBox: {
  marginTop: 10,
  flexDirection: "row",
  alignItems: "center",
  gap: 8,
},
selectedActionRow: {
  marginTop: 8,
  flexDirection: "row",
  alignItems: "center",
  gap: 8,
},

selectedFavoriteBtn: {
  flex: 1,
  height: 40,
  borderRadius: 12,
  backgroundColor: "#FEE2E2",
  alignItems: "center",
  justifyContent: "center",
  flexDirection: "row",
  gap: 6,
},

selectedFavoriteBtnText: {
  fontSize: 13,
  fontWeight: "700",
  color: "#EF4444",
},

selectedDeleteBtn: {
  flex: 1,
  height: 40,
  borderRadius: 12,
  backgroundColor: "#EF4444",
  alignItems: "center",
  justifyContent: "center",
  flexDirection: "row",
  gap: 6,
},

selectedDeleteBtnText: {
  fontSize: 13,
  fontWeight: "700",
  color: "#FFFFFF",
},
folderInput: {
  flex: 1,
  height: 40,
  paddingHorizontal: 12,
  borderRadius: 12,
  borderWidth: 1,
  borderColor: "#D1D5DB",
  backgroundColor: "#FFFFFF",
  fontSize: 14,
  color: "#111827",
},

createFolderBtn: {
  height: 40,
  paddingHorizontal: 14,
  borderRadius: 12,
  backgroundColor: "#6366f1",
  alignItems: "center",
  justifyContent: "center",
},

createFolderBtnText: {
  fontSize: 13,
  fontWeight: "700",
  color: "#FFFFFF",
},

folderRow: {
  paddingTop: 10,
  gap: 8,
},
favoriteFolderChip: {
  flexDirection: "row",
  alignItems: "center",
  gap: 6,
  paddingHorizontal: 12,
  paddingVertical: 8,
  borderRadius: 999,
  backgroundColor: "#FEE2E2",
},

favoriteFolderChipText: {
  fontSize: 13,
  fontWeight: "600",
  color: "#EF4444",
},
folderChip: {
  flexDirection: "row",
  alignItems: "center",
  gap: 6,
  paddingHorizontal: 12,
  paddingVertical: 8,
  borderRadius: 999,
  backgroundColor: "#EEF2FF",
},

folderChipText: {
  fontSize: 13,
  fontWeight: "600",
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
  selectedBadge: {
  position: "absolute",
  top: 6,
  left: 6,
  width: 24,
  height: 24,
  borderRadius: 12,
  backgroundColor: "#6366f1",
  alignItems: "center",
  justifyContent: "center",
  zIndex: 2,
},
  favoriteBadge: {
  position: "absolute",
  top: 6,
  right: 6,
  width: 24,
  height: 24,
  borderRadius: 12,
  backgroundColor: "rgba(255,255,255,0.9)",
  alignItems: "center",
  justifyContent: "center",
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
  modalActions: {
  width: 72,
  flexDirection: "row",
  alignItems: "center",
  justifyContent: "flex-end",
  gap: 12,
},
iconBtn: {
  alignItems: "center",
  justifyContent: "center",
},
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