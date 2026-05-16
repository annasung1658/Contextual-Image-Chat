import { Stack, useRouter, useSegments } from "expo-router";
import React, { useEffect, useState } from "react";
import * as SecureStore from "expo-secure-store";
// 🌟 웹과 모바일 환경을 구별하기 위해 Platform을 추가했습니다.
import { View, ActivityIndicator, Platform } from "react-native";

export default function RootLayout() {
  const [isLoading, setIsLoading] = useState(true);
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  
  const segments = useSegments(); // 현재 사용자가 머물고 있는 화면 위치 파악용
  const router = useRouter();

  // 1️⃣ 앱이 켜지자마자 창고(웹) 또는 금고(모바일) 안의 일주일짜리 토큰 검사하기
  useEffect(() => {
    const checkLoginStatus = async () => {
      try {
        let token = null;

        // 🚀 [핵심 보수] 웹 브라우저일 때는 localStorage를, 모바일일 때는 SecureStore를 바라봅니다!
        if (Platform.OS === "web") {
          token = localStorage.getItem("userToken");
        } else {
          token = await SecureStore.getItemAsync("userToken");
        }

        if (token) {
          setIsLoggedIn(true); // 토큰이 있다면 로그인 성공 상태로 전환!
        }
      } catch (error) {
        console.log("토큰 조회 에러:", error);
      } finally {
        setIsLoading(false); // 검사가 끝나면 로딩 해제
      }
    };

    checkLoginStatus();
  }, []);

  // 2️⃣ 로그인 상태와 화면 위치에 따라 자동 튕구기(Redirect) 통제
  useEffect(() => {
    if (isLoading) return; // 토큰 검사 중일 때는 아무것도 안 하고 대기

    // 현재 사용자가 'login' 화면 폴더 안에 있는지 여부 확인
    const inAuthGroup = segments[0] === "login";

    if (!isLoggedIn && !inAuthGroup) {
      // ❌ 로그인이 안 되었는데 메인 화면에 가려고 하면 ➡️ 로그인 화면으로 강제 이동!
      router.replace("/login");
    } else if (isLoggedIn && inAuthGroup) {
      //  이미 로그인했는데 로그인 화면에 머물려고 하면 ➡️ 메인 탭 화면으로 탈출!
      router.replace("/(tabs)");
    }
  }, [isLoggedIn, isLoading, segments]);

  // 3️⃣ 토큰 확인 중일 때는 화면에 뱅글뱅글 돌아가는 로딩창 띄우기
  if (isLoading) {
    return (
      <View style={{ flex: 1, justifyContent: "center", alignItems: "center" }}>
        <ActivityIndicator size="large" color="#4A00E0" />
      </View>
    );
  }

  // 4️⃣ 검사가 정상 완료되면 화면 레이아웃 작동 (모든 상단 바는 숨김)
  return <Stack screenOptions={{ headerShown: false }} />;
}