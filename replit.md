# Workspace

## Overview

문맥 기반 사진 검색 & 챗봇 앱 - pnpm workspace monorepo (TypeScript).

## App Stack

- **Mobile**: React Native + Expo (`artifacts/photo-search`)
- **Backend**: Node.js + Express (`artifacts/api-server`)
- **Main AI**: Gemini 1.5 Flash (이미지 분석, 키워드 추출)
- **Vector Search**: CLIP (이미지 임베딩, 시맨틱 검색)
- **Database**: PostgreSQL + pgvector + Drizzle ORM
- **Storage**: Cloudflare R2 (`@aws-sdk/client-s3`)
- **Queue**: BullMQ + IORedis (비동기 사진 분석 워커)
- **EXIF**: exifr (촬영 일시/GPS 추출, 업로드 시 즉시 처리)

## API Endpoints

- `POST /api/photos/upload` — 멀티파트 업로드 → R2 저장 → EXIF 추출 → DB 저장 → BullMQ 큐 등록
  - Header: `x-api-key`, `x-user-id`
  - Body: `multipart/form-data`, 필드명 `photo`, 최대 30MB
  - Response: `{ photoId, storageUrl, takenAt, takenAtSource, latitude, longitude, queueId, analysisStatus }`
- `GET /api/photos/:photoId/status` — 분석 진행 상태 조회

## Backend Modules

- `src/lib/r2.ts` — Cloudflare R2 업로드/삭제/Presigned URL
- `src/lib/exif.ts` — EXIF 추출 (exifr), `takenAtSource: exif | upload_time`
- `src/lib/queue.ts` — BullMQ Queue + Worker (concurrency 3, 3회 재시도, 지수 백오프)
- `src/middlewares/apiKey.ts` — `x-api-key` 헤더 인증
- `src/routes/photos/` — 업로드 + 상태 조회 라우터

## Analysis Pipeline (BullMQ Worker — 완전 구현)

파일: `src/lib/queue.ts`, `src/lib/ai-service.ts`

```
Step 0: DB에서 photo 레코드 + options 로드
Step 1: EXIF — 업로드 시 이미 완료 (stepsCompleted.exifExtracted = true)
Step 2: R2에서 이미지 다운로드 (downloadFromR2)
Step 3: CLIP ONNX 임베딩 생성 (512-dim, L2 정규화)
         └→ 7개 카테고리 Softmax 분류
         └→ photos.clip_embedding 저장
Step 4: Smart Gemini 라우팅
         ├─ Top-1 Score < 0.70 → Gemini 호출
         ├─ Top-1 - Top-2 gap < 0.15 → Gemini 호출
         ├─ category == "문서" → Gemini 호출 (OCR)
         └─ 그 외 → CLIP 카테고리만 저장 (Gemini 스킵)
```

## AI 서비스 (`src/lib/ai-service.ts`)

- **ClipService** (Singleton): onnxruntime-node ONNX 세션, 이미지 전처리 (sharp, 224×224 CHW, CLIP mean/std 정규화), L2 정규화된 512-dim 벡터, category_embeddings.json 기반 Softmax 분류
- **evaluateGeminiRouting()**: Softmax 조건 3가지 평가, 라우팅 결정 + 이유 반환
- **GeminiService**: `gemini-1.5-flash`, `response_mime_type: application/json`, JSON 스키마 고정 (`description, tags, category, text_in_image, language_detected`)
- CLIP 모델 없을 때 → 자동 폴백 (항상 Gemini 호출)

## 환경변수

| 변수 | 기본값 | 설명 |
|------|--------|------|
| `GEMINI_API_KEY` | 필수 | Google AI Studio API 키 |
| `CLIP_MODEL_PATH` | `./models/clip-vit-base-patch32.onnx` | ONNX 모델 경로 |
| `CLIP_CATEGORY_EMBEDDINGS_PATH` | `./models/category_embeddings.json` | 카테고리 임베딩 JSON |
| `CLIP_MODEL_INPUT_NAME` | `pixel_values` | ONNX 입력 텐서 이름 |
| `CLIP_MODEL_OUTPUT_NAME` | `image_embeds` | ONNX 출력 텐서 이름 |
| `WORKER_CONCURRENCY` | `1` | BullMQ Worker 동시 처리 수 |

## 배포 가이드

Oracle Cloud ARM Ubuntu 배포: `docs/WORKER_SETUP.md`
- CLIP ONNX 모델 다운로드 (HuggingFace)
- `scripts/generate_embeddings.py` — 카테고리 임베딩 사전 계산
- PM2 서비스 설정

## Monorepo Stack

- **Monorepo tool**: pnpm workspaces
- **Node.js version**: 24
- **Package manager**: pnpm
- **TypeScript version**: 5.9
- **API framework**: Express 5
- **Validation**: Zod (`zod/v4`), `drizzle-zod`
- **API codegen**: Orval (from OpenAPI spec)
- **Build**: esbuild (CJS bundle)

## Structure

```text
artifacts-monorepo/
├── artifacts/              # Deployable applications
│   └── api-server/         # Express API server
├── lib/                    # Shared libraries
│   ├── api-spec/           # OpenAPI spec + Orval codegen config
│   ├── api-client-react/   # Generated React Query hooks
│   ├── api-zod/            # Generated Zod schemas from OpenAPI
│   └── db/                 # Drizzle ORM schema + DB connection
├── scripts/                # Utility scripts (single workspace package)
│   └── src/                # Individual .ts scripts, run via `pnpm --filter @workspace/scripts run <script>`
├── pnpm-workspace.yaml     # pnpm workspace (artifacts/*, lib/*, lib/integrations/*, scripts)
├── tsconfig.base.json      # Shared TS options (composite, bundler resolution, es2022)
├── tsconfig.json           # Root TS project references
└── package.json            # Root package with hoisted devDeps
```

## TypeScript & Composite Projects

Every package extends `tsconfig.base.json` which sets `composite: true`. The root `tsconfig.json` lists all packages as project references. This means:

- **Always typecheck from the root** — run `pnpm run typecheck` (which runs `tsc --build --emitDeclarationOnly`). This builds the full dependency graph so that cross-package imports resolve correctly. Running `tsc` inside a single package will fail if its dependencies haven't been built yet.
- **`emitDeclarationOnly`** — we only emit `.d.ts` files during typecheck; actual JS bundling is handled by esbuild/tsx/vite...etc, not `tsc`.
- **Project references** — when package A depends on package B, A's `tsconfig.json` must list B in its `references` array. `tsc --build` uses this to determine build order and skip up-to-date packages.

## Root Scripts

- `pnpm run build` — runs `typecheck` first, then recursively runs `build` in all packages that define it
- `pnpm run typecheck` — runs `tsc --build --emitDeclarationOnly` using project references

## Packages

### `artifacts/api-server` (`@workspace/api-server`)

Express 5 API server. Routes live in `src/routes/` and use `@workspace/api-zod` for request and response validation and `@workspace/db` for persistence.

- Entry: `src/index.ts` — reads `PORT`, starts Express
- App setup: `src/app.ts` — mounts CORS, JSON/urlencoded parsing, routes at `/api`
- Routes: `src/routes/index.ts` mounts sub-routers; `src/routes/health.ts` exposes `GET /health` (full path: `/api/health`)
- Depends on: `@workspace/db`, `@workspace/api-zod`
- `pnpm --filter @workspace/api-server run dev` — run the dev server
- `pnpm --filter @workspace/api-server run build` — production esbuild bundle (`dist/index.cjs`)
- Build bundles an allowlist of deps (express, cors, pg, drizzle-orm, zod, etc.) and externalizes the rest

### `lib/db` (`@workspace/db`)

Database layer using Drizzle ORM with PostgreSQL. Exports a Drizzle client instance and schema models.

- `src/index.ts` — creates a `Pool` + Drizzle instance, exports schema
- `src/schema/index.ts` — barrel re-export of all models
- `src/schema/<modelname>.ts` — table definitions with `drizzle-zod` insert schemas (no models definitions exist right now)
- `drizzle.config.ts` — Drizzle Kit config (requires `DATABASE_URL`, automatically provided by Replit)
- Exports: `.` (pool, db, schema), `./schema` (schema only)

Production migrations are handled by Replit when publishing. In development, we just use `pnpm --filter @workspace/db run push`, and we fallback to `pnpm --filter @workspace/db run push-force`.

### `lib/api-spec` (`@workspace/api-spec`)

Owns the OpenAPI 3.1 spec (`openapi.yaml`) and the Orval config (`orval.config.ts`). Running codegen produces output into two sibling packages:

1. `lib/api-client-react/src/generated/` — React Query hooks + fetch client
2. `lib/api-zod/src/generated/` — Zod schemas

Run codegen: `pnpm --filter @workspace/api-spec run codegen`

### `lib/api-zod` (`@workspace/api-zod`)

Generated Zod schemas from the OpenAPI spec (e.g. `HealthCheckResponse`). Used by `api-server` for response validation.

### `lib/api-client-react` (`@workspace/api-client-react`)

Generated React Query hooks and fetch client from the OpenAPI spec (e.g. `useHealthCheck`, `healthCheck`).

### `scripts` (`@workspace/scripts`)

Utility scripts package. Each script is a `.ts` file in `src/` with a corresponding npm script in `package.json`. Run scripts via `pnpm --filter @workspace/scripts run <script>`. Scripts can import any workspace package (e.g., `@workspace/db`) by adding it as a dependency in `scripts/package.json`.
