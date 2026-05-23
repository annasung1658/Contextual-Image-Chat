
FROM node:24-slim

# 2. 시스템 의존성 설치 (Debian 환경에 맞춰 apt-get 사용)
# CLIP 엔진(ONNX)과 이미지 처리(Sharp)에 꼭 필요한 빌드 도구들입니다.
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    make \
    g++ \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# 3. pnpm 설치
RUN npm install -g pnpm@10.0.0

WORKDIR /app

# 4. 설정 파일들 복사
COPY package.json pnpm-workspace.yaml* pnpm-lock.yaml* tsconfig*.json ./

# 5. 전체 소스 복사
COPY . .

# 6. 깨끗한 설치를 위해 기존 모듈 삭제
RUN rm -rf node_modules

# 7. 의존성 설치
RUN pnpm install --recursive --frozen-lockfile || pnpm install --recursive

# 이후 실행은 docker-compose를 따름