/**
 * API client configuration.
 * On web: uses local Metro proxy (/api-proxy) to avoid CORS.
 * On native: uses EXPO_PUBLIC_API_BASE_URL from .env.
 */
import { Platform } from "react-native";

function getBaseUrl(): string {
  if (Platform.OS === "web" && typeof window !== "undefined") {
    return `${window.location.origin}/api-proxy`;
  }
  if (process.env.EXPO_PUBLIC_API_BASE_URL) {
    return process.env.EXPO_PUBLIC_API_BASE_URL;
  }
  return "http://localhost:12345";
}

export const API_BASE_URL = getBaseUrl();
export const API_KEY = process.env.EXPO_PUBLIC_API_KEY ?? "";
export const USER_ID =
  process.env.EXPO_PUBLIC_USER_ID ?? "ec92dd11-97fc-4993-8595-0bc1deb64472";

export const defaultHeaders = {
  "x-api-key": API_KEY,
  "x-user-id": USER_ID,
  "Content-Type": "application/json",
} as const;

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const url = `${API_BASE_URL}/api${path}`;
  const res = await fetch(url, {
    ...options,
    headers: {
      ...defaultHeaders,
      ...(options.headers ?? {}),
    },
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`API error ${res.status}: ${body}`);
  }
  return res.json() as Promise<T>;
}