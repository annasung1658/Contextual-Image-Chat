# Workspace

## Overview

문맥 기반 사진 검색 & 챗봇 앱 - pnpm workspace monorepo (TypeScript).

## App Stack

- **Mobile/Web**: React Native + Expo (`artifacts/photo-search`)
- **Backend**: Node.js + Express 5 (`artifacts/api-server`)
- **Main AI**: Gemini 2.5 Flash via Replit AI integration (이미지 분석, 키워드 추출, 검색 의도 파싱)
- **Vector Search**: CLIP ViT-B/32 ONNX (512-dim 이미지/텍스트 임베딩, 시맨틱 검색)
- **Database**: PostgreSQL + pgvector + Drizzle ORM
- **Storage**: Cloudflare R2 (`@aws-sdk/client-s3`)
- **Queue**: BullMQ + IORedis (비동기 사진 분석 워커)
- **EXIF**: exifr (촬영 일시/GPS 추출, 업로드 시 즉시 처리)

## API Endpoints

- `POST /api/photos/upload` — 멀티파트 업로드 → R2 저장 → EXIF 추출 → DB 저장 → BullMQ 큐 등록
  - Header: `x-api-key`, `x-user-id`
  - Body: `multipart/form-data`, 필드명 `photo`, 최대 30MB
  - Response: `{ photoId, storageUrl, takenAt, takenAtSource, latitude, longitude, queueId, analysisStatus }`
- `GET /api/photos` — 사진 목록 조회 (pagination: `limit`, `offset`)
- `GET /api/photos/:photoId/status` — 분석 진행 상태 조회
- `POST /api/search` — 자연어 검색 (Gemini 의도 파싱 + CLIP 텍스트 임베딩 + 하이브리드 검색)
  - Body: `{ query: string, limit?: number }`
  - Response: `{ query, intent, results: SearchResult[] }`

## Backend Modules

- `src/lib/r2.ts` — Cloudflare R2 업로드/삭제/Presigned URL
- `src/lib/exif.ts` — EXIF 추출 (exifr), `takenAtSource: exif | upload_time`
- `src/lib/queue.ts` — BullMQ Queue + Worker (concurrency 1 on ARM64, 3회 재시도, 지수 백오프)
- `src/lib/ai-service.ts` — ClipService, GeminiService, parseSearchIntent, evaluateGeminiRouting
- `src/middlewares/apiKey.ts` — `x-api-key` 헤더 인증
- `src/middlewares/userId.ts` — `x-user-id` 헤더 파싱
- `src/routes/photos/` — 업로드 + 목록 + 상태 조회 라우터
- `src/routes/search.ts` — 하이브리드 자연어 검색 (vector 70% + text 30%)

## Analysis Pipeline (BullMQ Worker — 완전 구현)

파일: `src/lib/queue.ts`, `src/lib/ai-service.ts`

```
Step 0: DB에서 photo 레코드 + options 로드
Step 1: EXIF — 업로드 시 이미 완료 (stepsCompleted.exifExtracted = true)
Step 2: R2에서 이미지 다운로드 (downloadFromR2)
Step 3: CLIP ONNX 임베딩 생성 (512-dim, L2 정규화)
         └→ 8개 카테고리 Softmax 분류 (음식/풍경/문서/사람/동물/사물/화면캡처/기타)
         └→ photos.clip_embedding 저장 (pgvector)
Step 4: Smart Gemini 라우팅
         ├─ Condition A: Top-1 Score < 0.70 → Gemini 호출
         ├─ Condition B: Top-1 - Top-2 gap < 0.15 → Gemini 호출
         ├─ Condition C: category ∈ {문서, 화면캡처} → 항상 Gemini 호출 (OCR)
         └─ 그 외 → CLIP 카테고리만 저장 (Gemini 스킵, CLIP-only)
```

## Search Pipeline (`src/routes/search.ts`)

```
1. Gemini로 한국어 쿼리 파싱 → SearchIntent { startDate, endDate, keywords, category, clipQuery }
2. CLIP getTextEmbedding(clipQuery) → 512-dim 텍스트 벡터 (영어 설명으로 변환해 품질 향상)
3. pgvector cosine similarity 검색 → vectorResults (pool.query 직접 사용)
4. Drizzle ORM 텍스트/필터 검색 → textResults
5. 하이브리드 점수: vectorScore * 0.70 + textScore * 0.30
6. 상위 N개 반환
```

## AI 서비스 (`src/lib/ai-service.ts`)

- **ClipService** (Singleton): onnxruntime-node ONNX 세션, 이미지 전처리 (sharp, 224×224 CHW, CLIP mean/std 정규화), L2 정규화된 512-dim 벡터, Softmax 분류
  - `getClassification(imageBuffer)` — 이미지 분류 + 임베딩 반환
  - `getTextEmbedding(text)` — 텍스트 임베딩 (CLIP 텍스트 인코더)
- **evaluateGeminiRouting()**: Softmax 조건 3가지 평가, 라우팅 결정 + 이유 반환
- **GeminiService**: Replit AI integration 경유, `gemini-2.5-flash`, `apiVersion: ""`, JSON 스키마 고정
- **parseSearchIntent()**: 한국어 쿼리 → SearchIntent, `clipQuery` 영어 변환

## Gemini 연동 주의사항

```typescript
new GoogleGenAI({ apiKey, httpOptions: { apiVersion: "", baseUrl } })
// baseUrl = process.env.GOOGLE_GENERATIVE_AI_BASE_URL (Replit AI integration)
// apiVersion: "" MUST be empty string (not "v1beta" etc.)
// model: "gemini-2.5-flash"
```

## Expo App

- **갤러리 탭** (`app/(tabs)/index.tsx`): 3열 그리드, 사진 상세 모달
- **검색 탭** (`app/(tabs)/search.tsx`): 자연어 검색 입력, 의도 칩 표시, 유사도 배지
- **API 클라이언트** (`constants/api.ts`): `x-api-key`, `x-user-id` 헤더 자동 포함
  - Web: Metro 프록시 (`window.location.origin/api-proxy`) — CORS 우회
  - Native: `EXPO_PUBLIC_API_BASE_URL` 환경변수 사용

## Metro 프록시 (CORS 해결)

Expo 웹 앱은 `expo.worf.replit.dev`에서 실행되고 API 서버는 `worf.replit.dev/api-server`에 있어 CORS 발생.
`metro.config.js`의 `server.enhanceMiddleware`로 `/api-proxy/*` → `localhost:8080/*` 프록시 설정.
브라우저가 동일 출처(Expo 도메인)로 요청 → CORS 없음.

## 환경변수

| 변수 | 설명 |
|------|------|
| `GEMINI_API_KEY` | Replit AI integration 자동 주입 |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Cloudflare R2 자격증명 |
| `R2_BUCKET_NAME`, `R2_ACCOUNT_ID` | R2 버킷 설정 |
| `R2_PUBLIC_URL` | R2 공개 URL (pub-xxx.r2.dev) |
| `REDIS_URL` | BullMQ 연결 |
| `API_SECRET_KEY` | x-api-key 인증 |
| `SESSION_SECRET` | 세션 서명 |
| `EXPO_PUBLIC_API_KEY` | Expo 앱 API 키 |
| `EXPO_PUBLIC_USER_ID` | 테스트 유저 UUID |
| `EXPO_PUBLIC_API_BASE_URL` | 네이티브용 API URL (Expo web은 Metro 프록시 사용) |
| `WORKER_CONCURRENCY` | BullMQ 동시 처리 (ARM64: 1) |

## Monorepo Stack

- **Monorepo tool**: pnpm workspaces
- **Node.js version**: 24
- **Package manager**: pnpm
- **TypeScript version**: 5.9
- **API framework**: Express 5
- **Validation**: Zod (`zod/v4`), `drizzle-zod`
- **Build**: esbuild (external: onnxruntime-node, sharp, @google/*)

## Structure

```text
artifacts-monorepo/
├── artifacts/
│   ├── api-server/         # Express 5 API server (port 8080)
│   └── photo-search/       # Expo React Native app
├── lib/
│   ├── api-spec/           # OpenAPI spec + Orval codegen config
│   ├── api-client-react/   # Generated React Query hooks
│   ├── api-zod/            # Generated Zod schemas from OpenAPI
│   └── db/                 # Drizzle ORM schema + DB connection
├── models/                 # CLIP ONNX model + tokenizer + embeddings
│   ├── clip/               # clip-vit-base-patch32.onnx, tokenizer.json, merges.txt
│   └── category_embeddings.json
└── scripts/                # Utility scripts
```

## TypeScript & Composite Projects

Every package extends `tsconfig.base.json` which sets `composite: true`. The root `tsconfig.json` lists all packages as project references. This means:

- **Always typecheck from the root** — run `pnpm run typecheck` (which runs `tsc --build --emitDeclarationOnly`).
- **`emitDeclarationOnly`** — only emit `.d.ts` files during typecheck; JS bundling is handled by esbuild/Metro.
- **Project references** — when package A depends on package B, A's `tsconfig.json` must list B in its `references` array.

## Root Scripts

- `pnpm run build` — runs `typecheck` first, then recursively runs `build` in all packages that define it
- `pnpm run typecheck` — runs `tsc --build --emitDeclarationOnly` using project references
