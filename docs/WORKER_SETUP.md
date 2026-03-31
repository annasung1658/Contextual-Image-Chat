# Worker Setup Guide — Oracle Cloud ARM Ubuntu

이 가이드는 Oracle Cloud (ARM64/aarch64 Ubuntu) 서버에서  
CLIP + Gemini 분석 워커를 실행하기 위한 전체 설정 방법을 안내합니다.

---

## 1. 시스템 패키지 설치

```bash
sudo apt update && sudo apt upgrade -y

# Node.js 20 LTS
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs

# pnpm
npm install -g pnpm

# 이미지 처리 (sharp 네이티브 의존성)
sudo apt install -y \
  libvips-dev \
  libheif-dev \
  libexif-dev \
  libjpeg-turbo8-dev \
  libpng-dev \
  libwebp-dev

# 기타 빌드 도구
sudo apt install -y build-essential python3-pip git

# Redis (로컬 Redis가 필요한 경우)
sudo apt install -y redis-server
sudo systemctl enable redis-server
sudo systemctl start redis-server
```

---

## 2. CLIP ONNX 모델 다운로드

### 방법 A — HuggingFace CLI (권장)

```bash
pip3 install huggingface_hub

# 비주얼 인코더 ONNX 모델 다운로드
python3 - <<'EOF'
from huggingface_hub import hf_hub_download

# Visual-only encoder (512-dim 출력, 파일 크기 ~350MB)
path = hf_hub_download(
    repo_id="Xenova/clip-vit-base-patch32",
    filename="onnx/vision_model.onnx",
    local_dir="./models"
)
print(f"Downloaded to: {path}")
EOF

mv ./models/onnx/vision_model.onnx ./models/clip-vit-base-patch32.onnx
```

### 방법 B — 직접 다운로드

```bash
mkdir -p models
cd models
wget "https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/main/onnx/vision_model.onnx" \
  -O clip-vit-base-patch32.onnx
```

> **주의**: 이 모델의 ONNX 출력 이름은 `last_hidden_state`입니다.  
> 아래 환경변수를 설정하세요:  
> `CLIP_MODEL_INPUT_NAME=pixel_values`  
> `CLIP_MODEL_OUTPUT_NAME=last_hidden_state`  
> (last_hidden_state [1,50,768] → mean-pool → 768-dim이므로, 512-dim 모델은 아래 방법 C 사용)

### 방법 C — Optimum 익스포트 (512-dim 임베딩, 정확도 최고)

```bash
pip3 install optimum[onnxruntime] transformers

optimum-cli export onnx \
  --model openai/clip-vit-base-patch32 \
  --task feature-extraction \
  ./models/clip_onnx/

# 비주얼 인코더만 사용
cp ./models/clip_onnx/vision_model.onnx ./models/clip-vit-base-patch32.onnx
```

이 경우:
- 입력 이름: `pixel_values`
- 출력 이름: `image_embeds` (512-dim, L2 정규화됨)

---

## 3. 카테고리 임베딩 생성

CLIP 분류를 위해 7개 카테고리의 텍스트 임베딩을 사전 계산합니다.

```bash
pip3 install torch transformers numpy
```

```python
# scripts/generate_embeddings.py
import json
import torch
import numpy as np
from transformers import CLIPProcessor, CLIPModel

CATEGORIES = ["음식", "풍경", "문서", "사람", "동물", "사물", "기타"]
CATEGORY_PROMPTS = {
    "음식": ["a photo of food", "a photo of meal", "음식 사진"],
    "풍경": ["a photo of landscape", "a photo of nature scenery", "풍경 사진"],
    "문서": ["a photo of document", "a photo of text", "a screenshot", "문서 사진"],
    "사람": ["a photo of a person", "a portrait photo", "사람 사진"],
    "동물": ["a photo of an animal", "a photo of a pet", "동물 사진"],
    "사물": ["a photo of objects", "a photo of things", "사물 사진"],
    "기타": ["a photo", "miscellaneous", "기타"],
}

model = CLIPModel.from_pretrained("openai/clip-vit-base-patch32")
processor = CLIPProcessor.from_pretrained("openai/clip-vit-base-patch32")
model.eval()

embeddings = {}
with torch.no_grad():
    for cat, prompts in CATEGORY_PROMPTS.items():
        inputs = processor(text=prompts, return_tensors="pt", padding=True)
        text_features = model.get_text_features(**inputs)
        # 평균 → L2 정규화
        avg = text_features.mean(dim=0)
        norm = avg / avg.norm()
        embeddings[cat] = norm.tolist()
        print(f"  {cat}: {len(norm)} dims, norm={norm.norm():.4f}")

output_path = "./models/category_embeddings.json"
with open(output_path, "w", encoding="utf-8") as f:
    json.dump(embeddings, f, ensure_ascii=False, indent=2)

print(f"\nSaved category embeddings to {output_path}")
print("Categories:", list(embeddings.keys()))
```

```bash
python3 scripts/generate_embeddings.py
```

생성 결과:
```
models/
├── clip-vit-base-patch32.onnx      (~350MB)
└── category_embeddings.json        (~28KB)
```

---

## 4. 환경변수 설정 (.env)

```env
# ─── Redis ──────────────────────────────────────────────────
REDIS_URL=redis://localhost:6379

# ─── Cloudflare R2 ──────────────────────────────────────────
R2_ACCOUNT_ID=your_account_id
R2_ACCESS_KEY_ID=your_access_key
R2_SECRET_ACCESS_KEY=your_secret_key
R2_BUCKET_NAME=your_bucket
R2_PUBLIC_URL=https://pub-xxxx.r2.dev

# ─── Gemini (Replit AI Integration — API 키 불필요) ───────────
AI_INTEGRATIONS_GEMINI_BASE_URL=<자동 설정됨>
AI_INTEGRATIONS_GEMINI_API_KEY=<자동 설정됨>
# 모델: gemini-2.5-flash (Replit AI Integration 경유)

# ─── CLIP 모델 경로 ──────────────────────────────────────────
CLIP_MODEL_PATH=./models/clip-vit-base-patch32.onnx
CLIP_CATEGORY_EMBEDDINGS_PATH=./models/category_embeddings.json
CLIP_MODEL_INPUT_NAME=pixel_values
CLIP_MODEL_OUTPUT_NAME=image_embeds

# ─── Worker 설정 ─────────────────────────────────────────────
WORKER_CONCURRENCY=1          # ARM 서버 메모리 절약: 1~2 권장
                               # CLIP 모델 ~500MB + 이미지 처리 메모리
```

> **ARM 리소스 최적화 팁**:  
> Oracle Cloud ARM A1 Flex (1 OCPU / 6GB RAM) 기준으로  
> `WORKER_CONCURRENCY=1`이 안정적입니다.  
> 4 OCPU / 24GB RAM이면 `WORKER_CONCURRENCY=3`까지 가능합니다.

---

## 5. 의존성 설치 및 빌드

```bash
# 프로젝트 루트에서
pnpm install --no-frozen-lockfile

# API 서버 빌드
pnpm --filter @workspace/api-server run build

# 빌드 결과 확인
ls artifacts/api-server/dist/
```

---

## 6. 서비스 실행

### 개발 환경

```bash
pnpm --filter @workspace/api-server run dev
```

### 프로덕션 (PM2)

```bash
npm install -g pm2

pm2 start artifacts/api-server/dist/index.mjs \
  --name "photo-api" \
  --env production

pm2 save
pm2 startup
```

---

## 7. 분석 파이프라인 흐름

```
업로드 요청 (POST /api/photos/upload)
  │
  ├─ [즉시] multer → R2 업로드 → EXIF 추출 → DB 저장 → BullMQ 큐 등록
  │
  └─ [비동기 Worker]
       │
       ├─ Step 1: EXIF (업로드 시 이미 완료)
       │
       ├─ Step 2: R2에서 이미지 다운로드
       │
       ├─ Step 3: CLIP ONNX 임베딩 (512-dim → photos.clip_embedding)
       │     └─ Softmax 분류 → 7개 카테고리 신뢰도 점수
       │
       └─ Step 4: Gemini 호출 판단 (Smart Routing)
             ├─ Top-1 Score < 0.70  → Gemini 호출
             ├─ Top-1 - Top-2 < 0.15 → Gemini 호출
             ├─ Category = 문서  → Gemini 호출 (OCR)
             └─ 그 외 → CLIP 카테고리만 저장
```

---

## 8. 로그 예시

워커 정상 실행 시 아래와 같은 로그가 출력됩니다:

```
[INFO] [CLIP] onnxruntime-node loaded
[INFO] [CLIP] ONNX session created successfully {"modelPath":"./models/clip-vit-base-patch32.onnx"}
[INFO] [CLIP] Category embeddings loaded {"categories":["음식","풍경","문서","사람","동물","사물","기타"]}
[INFO] Photo analysis worker started {"concurrency":1}
[INFO] Analysis job started {"photoId":"...","attempt":1}
[INFO] [Step 3] Generating 512-dim CLIP embedding {"photoId":"..."}
[INFO] [Step 3] CLIP embedding stored {"topCategory":"풍경","topScore":"0.821","secondScore":"0.109"}
[INFO] [Step 4] Gemini routing decision {"shouldCallGemini":false,"reason":"confident(score=0.821,cat=풍경)"}
[INFO] Analysis job completed {"photoId":"..."}
```

---

## 9. 트러블슈팅

| 증상 | 원인 | 해결책 |
|------|------|--------|
| `onnxruntime-node not available` | 패키지 미설치 또는 ARM 빌드 실패 | `pnpm install --no-frozen-lockfile` 재실행 |
| `Model file not found` | ONNX 파일 경로 오류 | `CLIP_MODEL_PATH` 환경변수 확인 |
| `Output 'image_embeds' not found` | ONNX 모델 출력 이름 불일치 | `CLIP_MODEL_OUTPUT_NAME` 환경변수 수정 |
| `GEMINI_API_KEY not set` | Gemini 키 미설정 | `.env`에 `GEMINI_API_KEY` 추가 |
| `sharp` 빌드 오류 | libvips 미설치 | `sudo apt install libvips-dev` |
| 메모리 부족 | CLIP 모델 + 이미지 버퍼 | `WORKER_CONCURRENCY=1`로 설정 |
