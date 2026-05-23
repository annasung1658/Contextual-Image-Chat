import React, { useState } from "react";
import { StyleSheet, Text, TextInput, TouchableOpacity, View, Alert, Platform } from "react-native";
import * as SecureStore from "expo-secure-store";
import { useRouter } from "expo-router";

export default function LoginScreen() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const router = useRouter();

  const handleLogin = async () => {
    if (!email || !password) {
      if (Platform.OS === "web") {
        alert("이메일과 비밀번호를 모두 입력해주세요.");
      } else {
        Alert.alert("알림", "이메일과 비밀번호를 모두 입력해주세요.");
      }
      return;
    }

    try {
      const response = await fetch("http://localhost:12345/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });

      const data = await response.json();

      if (response.ok) {
        if (Platform.OS === "web") {
          localStorage.setItem("userToken", data.token);
          
          // 🚀 [무적의 우회 치트키] 원래 내 주소(http://localhost:8081)로 브라우저 자체를 튕겨버립니다!
          // 어차피 방금 위에 토큰을 저장했기 때문에, 홈 화면이 켜지면서 자동으로 로그인 통과 처리됩니다.
          window.location.assign(window.location.origin);
        } else {
          await SecureStore.setItemAsync("userToken", data.token);
          router.replace("/(tabs)"); 
        }
      } else {
        if (Platform.OS === "web") {
          alert(data.message || "정보를 다시 확인해주세요.");
        } else {
          Alert.alert("로그인 실패", data.message || "정보를 다시 확인해주세요.");
        }
      }
    } catch (error) {
      if (Platform.OS === "web") {
        alert("서버와 연결할 수 없습니다. 백엔드가 작동 중인지 확인하세요.");
      } else {
        Alert.alert("오류", "서버와 연결할 수 없습니다. 백엔드가 작동 중인지 확인하세요.");
      }
    }
  };

  return (
    <View style={styles.container}>
      <Text style={styles.title}>AI 사진 갤러리 📸</Text>
      
      <TextInput 
        style={styles.input} 
        placeholder="이메일 아이디" 
        value={email} 
        onChangeText={setEmail}
        autoCapitalize="none"
        keyboardType="email-address"
      />
      
      <TextInput 
        style={styles.input} 
        placeholder="비밀번호" 
        value={password} 
        onChangeText={setPassword}
        secureTextEntry
      />
      
      <TouchableOpacity style={styles.button} onPress={handleLogin}>
        <Text style={styles.buttonText}>로그인</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, justifyContent: "center", padding: 30, backgroundColor: "#fff" },
  title: { fontSize: 26, fontWeight: "bold", marginBottom: 40, textAlign: "center", color: "#4A00E0" },
  input: { borderWidth: 1, borderColor: "#ccc", padding: 15, borderRadius: 8, marginBottom: 15, fontSize: 16 },
  button: { backgroundColor: "#4A00E0", padding: 15, borderRadius: 8, alignItems: "center", marginTop: 10 },
  buttonText: { color: "#fff", fontSize: 18, fontWeight: "bold" }
});