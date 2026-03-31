-- ============================================================
-- 문맥 기반 사진 검색 & 챗봇 앱 - Supabase(PostgreSQL) 스키마
-- 스택: Gemini 1.5 Flash | CLIP | BullMQ | Cloudflare R2
-- ============================================================

-- pgvector 확장 활성화 (Supabase에서는 Dashboard > Database > Extensions에서도 가능)
CREATE EXTENSION IF NOT EXISTS vector;

-- ============================================================
-- 1. ENUM 타입
-- ============================================================
DO $$ BEGIN
    CREATE TYPE analysis_status AS ENUM ('pending', 'processing', 'completed', 'failed');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ============================================================
-- 2. users 테이블
-- ============================================================
CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email TEXT UNIQUE NOT NULL,
    display_name TEXT,
    avatar_url TEXT,

    -- 개인 타임라인: 인생 구간 레이블
    -- 형식: [{ "label": "고3 시절", "start_date": "2018-03-01", "end_date": "2019-02-28", "color": "#FF5733" }]
    timeline_periods JSONB NOT NULL DEFAULT '[]'::jsonb,

    -- 사용자 환경설정
    preferences JSONB NOT NULL DEFAULT '{}'::jsonb,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);

COMMENT ON COLUMN users.timeline_periods IS
  '사용자 정의 인생 타임라인 구간 배열. 각 항목: {label, start_date, end_date, color?}';

-- ============================================================
-- 3. photos 테이블
-- ============================================================
CREATE TABLE IF NOT EXISTS photos (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,

    -- ── Cloudflare R2 저장 정보 ──────────────────────────────
    storage_url TEXT NOT NULL,          -- R2 공개 CDN URL
    storage_key TEXT NOT NULL UNIQUE,   -- R2 버킷 내 객체 키
    thumbnail_url TEXT,                 -- 썸네일 URL (소형 미리보기)

    -- ── EXIF 메타데이터 (최우선 활용) ─────────────────────────
    -- 형식: { taken_at, lat, lng, altitude, camera_make, camera_model,
    --         focal_length, exposure_time, f_number, iso, orientation }
    exif_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,

    -- 실제 촬영 일시 (EXIF 우선 → Gemini 추론 → 업로드 시각 순)
    taken_at TIMESTAMPTZ,
    taken_at_source TEXT DEFAULT 'upload_time'
        CHECK (taken_at_source IN ('exif', 'gemini', 'upload_time')),

    -- ── 위치 정보 (EXIF GPS 우선) ─────────────────────────────
    latitude DOUBLE PRECISION,
    longitude DOUBLE PRECISION,
    location_name TEXT,             -- 역지오코딩 결과 (예: "서울 강남구")

    -- ── Gemini 1.5 Flash 분석 결과 (최소 JSON) ───────────────
    -- EXIF가 없는 경우에만 Gemini 호출
    -- 형식: { "scene": "해변", "objects": ["모래", "파도"],
    --         "people_count": 3, "mood": "밝음",
    --         "period_guess": "2019년 여름",
    --         "keywords": ["여름", "바다", "가족"] }
    gemini_analysis JSONB,

    -- ── 검색 키워드 (Gemini + EXIF 파생) ─────────────────────
    -- 형식: ["여름", "바다", "2019", "강남구", "가족"]
    search_keywords JSONB NOT NULL DEFAULT '[]'::jsonb,

    -- ── CLIP 이미지 임베딩 (512차원, ViT-B/32 기본) ───────────
    clip_embedding vector(512),

    -- ── 파일 정보 ────────────────────────────────────────────
    file_name TEXT,
    file_size_bytes INTEGER,
    mime_type TEXT DEFAULT 'image/jpeg',
    width_px INTEGER,
    height_px INTEGER,

    -- ── 사용자 정의 ──────────────────────────────────────────
    caption TEXT,                   -- 사용자 직접 입력 설명
    is_favorite BOOLEAN NOT NULL DEFAULT FALSE,

    -- users.timeline_periods 레이블 참조 (예: "고3 시절")
    timeline_label TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 조회 인덱스
CREATE INDEX IF NOT EXISTS idx_photos_user_id     ON photos(user_id);
CREATE INDEX IF NOT EXISTS idx_photos_taken_at    ON photos(taken_at DESC);
CREATE INDEX IF NOT EXISTS idx_photos_user_taken  ON photos(user_id, taken_at DESC);
CREATE INDEX IF NOT EXISTS idx_photos_location    ON photos(user_id) WHERE latitude IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_photos_favorite    ON photos(user_id, is_favorite) WHERE is_favorite = TRUE;
CREATE INDEX IF NOT EXISTS idx_photos_timeline    ON photos(user_id, timeline_label);

-- CLIP 벡터 유사도 검색 인덱스 (IVFFlat - 근사 최근접 이웃)
-- lists 값은 sqrt(row_count) 정도로 조정 권장
CREATE INDEX IF NOT EXISTS idx_photos_clip_embedding
    ON photos USING ivfflat (clip_embedding vector_cosine_ops)
    WITH (lists = 100);

-- 키워드 전문 검색 인덱스 (JSONB GIN)
CREATE INDEX IF NOT EXISTS idx_photos_keywords_gin
    ON photos USING gin (search_keywords jsonb_path_ops);

COMMENT ON COLUMN photos.clip_embedding IS
  'CLIP ViT-B/32 이미지 임베딩 (512차원). 코사인 유사도 기반 시맨틱 검색.';
COMMENT ON COLUMN photos.gemini_analysis IS
  'Gemini 1.5 Flash 최소 JSON. EXIF 촬영 일시/위치가 없는 경우에만 호출.';
COMMENT ON COLUMN photos.taken_at_source IS
  'exif: EXIF DateTimeOriginal | gemini: AI 추론값 | upload_time: 업로드 시각';

-- ============================================================
-- 4. analysis_queue 테이블 (BullMQ 연동 추적)
-- ============================================================
CREATE TABLE IF NOT EXISTS analysis_queue (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    photo_id UUID NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
    user_id  UUID NOT NULL REFERENCES users(id)  ON DELETE CASCADE,

    -- ── BullMQ 잡 연동 ────────────────────────────────────────
    bullmq_job_id    TEXT,
    bullmq_queue_name TEXT DEFAULT 'photo-analysis',

    -- ── 분석 상태 ─────────────────────────────────────────────
    status analysis_status NOT NULL DEFAULT 'pending',

    -- 완료된 분석 단계 추적
    -- 형식: { "exif_extracted": true, "clip_embedded": false, "gemini_analyzed": false }
    steps_completed JSONB NOT NULL DEFAULT '{}'::jsonb,

    -- ── 재시도 관리 ───────────────────────────────────────────
    attempt_count INTEGER NOT NULL DEFAULT 0,
    max_attempts  INTEGER NOT NULL DEFAULT 3,

    -- 마지막 에러 정보
    last_error    TEXT,
    last_error_at TIMESTAMPTZ,

    -- ── 우선순위 (낮을수록 높은 우선순위) ──────────────────────
    priority INTEGER NOT NULL DEFAULT 0,

    -- 분석 옵션
    -- 형식: { "skip_gemini": false, "force_reanalyze": false }
    options JSONB NOT NULL DEFAULT '{}'::jsonb,

    -- ── 타임스탬프 ───────────────────────────────────────────
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at   TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_queue_status    ON analysis_queue(status, created_at);
CREATE INDEX IF NOT EXISTS idx_queue_photo     ON analysis_queue(photo_id);
CREATE INDEX IF NOT EXISTS idx_queue_user      ON analysis_queue(user_id, status);
CREATE INDEX IF NOT EXISTS idx_queue_bullmq    ON analysis_queue(bullmq_job_id) WHERE bullmq_job_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_queue_pending   ON analysis_queue(priority DESC, created_at ASC)
    WHERE status = 'pending';

COMMENT ON TABLE analysis_queue IS
  'BullMQ 비동기 사진 분석 작업 추적. 처리 순서: EXIF 추출 → CLIP 임베딩 → Gemini 분석';
COMMENT ON COLUMN analysis_queue.steps_completed IS
  '완료된 단계: { exif_extracted, clip_embedded, gemini_analyzed }';
COMMENT ON COLUMN analysis_queue.status IS
  'pending(대기) | processing(처리중) | completed(완료) | failed(실패)';

-- ============================================================
-- 5. 자동 updated_at 트리거
-- ============================================================
CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_users_updated_at ON users;
CREATE TRIGGER trg_users_updated_at
    BEFORE UPDATE ON users
    FOR EACH ROW EXECUTE FUNCTION update_updated_at();

DROP TRIGGER IF EXISTS trg_photos_updated_at ON photos;
CREATE TRIGGER trg_photos_updated_at
    BEFORE UPDATE ON photos
    FOR EACH ROW EXECUTE FUNCTION update_updated_at();

DROP TRIGGER IF EXISTS trg_queue_updated_at ON analysis_queue;
CREATE TRIGGER trg_queue_updated_at
    BEFORE UPDATE ON analysis_queue
    FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ============================================================
-- 6. 벡터 유사도 검색 헬퍼 함수
-- ============================================================

-- 코사인 유사도로 가장 가까운 사진 검색
-- 사용법: SELECT * FROM search_photos_by_vector('[0.1, 0.2, ...]', 'user-uuid', 10);
CREATE OR REPLACE FUNCTION search_photos_by_vector(
    query_embedding vector(512),
    p_user_id UUID,
    p_limit INTEGER DEFAULT 20
)
RETURNS TABLE (
    id UUID,
    storage_url TEXT,
    thumbnail_url TEXT,
    taken_at TIMESTAMPTZ,
    location_name TEXT,
    search_keywords JSONB,
    timeline_label TEXT,
    similarity FLOAT
) AS $$
BEGIN
    RETURN QUERY
    SELECT
        p.id,
        p.storage_url,
        p.thumbnail_url,
        p.taken_at,
        p.location_name,
        p.search_keywords,
        p.timeline_label,
        1 - (p.clip_embedding <=> query_embedding) AS similarity
    FROM photos p
    WHERE p.user_id = p_user_id
      AND p.clip_embedding IS NOT NULL
    ORDER BY p.clip_embedding <=> query_embedding
    LIMIT p_limit;
END;
$$ LANGUAGE plpgsql;

COMMENT ON FUNCTION search_photos_by_vector IS
  'CLIP 벡터 코사인 유사도로 의미론적으로 가장 유사한 사진을 검색합니다.';
