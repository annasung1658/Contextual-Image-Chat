/**
 * AI Service — CLIP + Gemini
 *
 * Pipeline:
 *   image → CLIP (ViT-B/32, combined ONNX) → 512-dim embedding
 *        → cosine similarity vs category text embeddings
 *        → softmax classification
 *        → smart routing decision
 *        → Gemini (if needed, via GEMINI_API_KEY)
 */
import path from "node:path";
import fs from "node:fs";
import sharp from "sharp";
import { GoogleGenAI } from "@google/genai";
import { ClipTokenizer } from "./clip-tokenizer";
import { logger } from "./logger";

// ─── CLIP Preprocessing Constants ─────────────────────────────────────────────
const CLIP_MEAN = [0.48145466, 0.4578275, 0.40821073] as const;
const CLIP_STD = [0.26862954, 0.26130258, 0.27577711] as const;
const IMG_SIZE = 224;

// ─── Category Definitions ─────────────────────────────────────────────────────
export const CATEGORIES = [
  "음식",
  "풍경",
  "문서",
  "사람",
  "동물",
  "사물",
  "화면캡처",
  "기타",
] as const;
export type Category = (typeof CATEGORIES)[number];

/**
 * English prompts for each category.
 * CLIP was trained on English text, so English prompts produce better embeddings.
 */
const CATEGORY_PROMPTS: Record<Category, string> = {
  음식: "a photo of food or a meal",
  풍경: "a photo of a landscape or scenery",
  문서: "a photo of a printed document or paper with text",
  사람: "a photo of a person or people",
  동물: "a photo of an animal or pet",
  사물: "a photo of objects or everyday items",
  화면캡처: "a screenshot of a computer screen or mobile application",
  기타: "a photo",
};

// ─── Smart Routing Thresholds ─────────────────────────────────────────────────
const CONFIDENCE_THRESHOLD = 0.7; // Condition A: top-1 below this → Gemini
const AMBIGUITY_GAP = 0.15; // Condition B: top-1 minus top-2 below this → Gemini
const DOCUMENT_CATEGORIES = new Set<Category>(["문서", "화면캡처"]); // Condition C

// ─── Public Interfaces ────────────────────────────────────────────────────────
export interface ClassificationResult {
  topCategory: Category;
  topScore: number;
  secondScore: number;
  scores: Record<Category, number>;
}

export interface GeminiRoutingDecision {
  shouldCall: boolean;
  reason: string;
}

export interface GeminiAnalysisResult {
  description: string;
  tags: string[];
  category: string;
  text_in_image: string | null;
  language_detected: string | null;
}

// ─── Math Utilities ───────────────────────────────────────────────────────────
function l2Normalize(v: Float32Array): Float32Array {
  let norm = 0;
  for (let i = 0; i < v.length; i++) norm += v[i]! * v[i]!;
  norm = Math.sqrt(norm);
  if (norm < 1e-10) return v;
  return new Float32Array(v.map((x) => x / norm));
}

function dotProduct(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i]! * (b[i] ?? 0);
  return sum;
}

function softmax(scores: number[]): number[] {
  const max = Math.max(...scores);
  const exps = scores.map((s) => Math.exp(s - max));
  const total = exps.reduce((a, b) => a + b, 0);
  return exps.map((e) => e / total);
}

// ─── ONNX session shim (onnxruntime-node runtime types) ───────────────────────
interface OrtTensor {
  data: Float32Array;
  dims: number[];
}
interface OrtSession {
  readonly inputNames: readonly string[];
  readonly outputNames: readonly string[];
  run(
    feeds: Record<string, unknown>,
  ): Promise<Record<string, OrtTensor>>;
}
interface OrtModule {
  InferenceSession: {
    create(
      modelPath: string,
      options: Record<string, unknown>,
    ): Promise<OrtSession>;
  };
  Tensor: new (
    type: string,
    data: Float32Array | Int32Array | BigInt64Array,
    dims: number[],
  ) => unknown;
}

// ─── CLIP Service (Singleton) ─────────────────────────────────────────────────
class ClipService {
  private static _inst: ClipService;

  private ort: OrtModule | null = null;
  private session: OrtSession | null = null;
  private tokenizer: ClipTokenizer | null = null;

  // Flags discovered at init time
  private hasTextInputs = false; // combined model?
  private hasImageEmbeds = false;
  private hasLogitsPerImage = false;

  // Tokenized sequences for all 8 categories (computed at startup)
  private categoryTokens: Array<{ inputIds: BigInt64Array; attentionMask: BigInt64Array }> = [];

  private _ready = false;
  private _initPromise: Promise<void> | null = null;

  static getInstance(): ClipService {
    if (!ClipService._inst) ClipService._inst = new ClipService();
    return ClipService._inst;
  }

  async ensureInitialized(): Promise<void> {
    if (this._ready) return;
    if (this._initPromise) return this._initPromise;
    this._initPromise = this._init();
    return this._initPromise;
  }

  private async _init(): Promise<void> {
    // 1. Load onnxruntime-node
    try {
      this.ort = (await import("onnxruntime-node")) as unknown as OrtModule;
      logger.info("[CLIP] onnxruntime-node loaded");
    } catch (err) {
      logger.warn({ err }, "[CLIP] onnxruntime-node unavailable — CLIP disabled");
      return;
    }

    // 2. Locate model file
    // Default path relative to the api-server working directory (artifacts/api-server/)
    // Goes up two levels to workspace root, then into models/clip/
    const modelPath =
      process.env["CLIP_MODEL_PATH"] ??
      path.resolve("../../models/clip/model_quantized.onnx");

    if (!fs.existsSync(modelPath)) {
      logger.warn(
        { modelPath },
        "[CLIP] Model file not found — run `node scripts/download-model.js` first",
      );
      return;
    }

    // 3. Create ONNX session
    try {
      this.session = await this.ort.InferenceSession.create(modelPath, {
        executionProviders: ["cpu"],
        graphOptimizationLevel: "all",
        enableCpuMemArena: false,
        interOpNumThreads: 1,
        intraOpNumThreads: 2,
      });
    } catch (err) {
      logger.warn({ err, modelPath }, "[CLIP] Failed to create ONNX session");
      return;
    }

    // 4. Probe model structure
    const inputs = [...this.session.inputNames];
    const outputs = [...this.session.outputNames];
    this.hasTextInputs = inputs.includes("input_ids");
    this.hasImageEmbeds = outputs.includes("image_embeds");
    this.hasLogitsPerImage = outputs.includes("logits_per_image");

    logger.info(
      { inputs, outputs, hasTextInputs: this.hasTextInputs, hasLogitsPerImage: this.hasLogitsPerImage },
      "[CLIP] 모델 로드 완료",
    );

    // 5. Load tokenizer + pre-tokenize category prompts (combined model only)
    if (this.hasTextInputs) {
      await this._loadTokenizerAndTokenize();
    } else {
      logger.info("[CLIP] Vision-only model detected — classification not supported");
    }

    this._ready = true;
    logger.info("[CLIP] 초기화 완료 — 준비됨");
  }

  /**
   * Load tokenizer and pre-tokenize all 8 category prompts.
   * No model inference needed at startup — we run the model at inference time
   * with the image + all 8 category texts simultaneously.
   */
  private async _loadTokenizerAndTokenize(): Promise<void> {
    const tokenizerPath =
      process.env["CLIP_TOKENIZER_PATH"] ??
      path.resolve("../../models/clip/tokenizer.json");

    if (!fs.existsSync(tokenizerPath)) {
      logger.warn(
        { tokenizerPath },
        "[CLIP] tokenizer.json not found — classification unavailable",
      );
      return;
    }

    try {
      this.tokenizer = ClipTokenizer.fromFile(tokenizerPath);
      logger.info({ tokenizerPath }, "[CLIP] Tokenizer loaded");
    } catch (err) {
      logger.warn({ err }, "[CLIP] Failed to load tokenizer");
      return;
    }

    // Tokenize all category prompts at startup (no model inference yet)
    this.categoryTokens = CATEGORIES.map((cat) =>
      this.tokenizer!.encode(CATEGORY_PROMPTS[cat]),
    );

    logger.info(
      { count: this.categoryTokens.length, categories: [...CATEGORIES] },
      "[CLIP] Category prompts tokenized — ready for inference",
    );
  }

  get isAvailable(): boolean {
    return this._ready && this.session !== null;
  }

  get canClassify(): boolean {
    return this.isAvailable && this.hasTextInputs && this.categoryTokens.length === CATEGORIES.length;
  }

  // ─── Image preprocessing (CLIP standard: resize 224, normalize) ────────────
  private async _preprocessImage(imageBuffer: Buffer): Promise<Float32Array> {
    const raw = await sharp(imageBuffer)
      .resize(IMG_SIZE, IMG_SIZE, { fit: "cover", position: "center" })
      .removeAlpha()
      .raw()
      .toBuffer();

    const float32 = new Float32Array(3 * IMG_SIZE * IMG_SIZE);
    const plane = IMG_SIZE * IMG_SIZE;
    for (let i = 0; i < plane; i++) {
      float32[i] = (raw[i * 3]! / 255 - CLIP_MEAN[0]) / CLIP_STD[0];           // R
      float32[plane + i] = (raw[i * 3 + 1]! / 255 - CLIP_MEAN[1]) / CLIP_STD[1]; // G
      float32[2 * plane + i] = (raw[i * 3 + 2]! / 255 - CLIP_MEAN[2]) / CLIP_STD[2]; // B
    }
    return float32;
  }

  /**
   * Build classification result from raw logits_per_image output [1, N].
   * Uses the model's built-in temperature scaling (more accurate than manual cosine).
   */
  private _buildClassification(logitsData: Float32Array): ClassificationResult {
    // logitsData is shape [1, N] — first row is our image's scores vs each category
    const scores = softmax(Array.from(logitsData));
    const indexed = CATEGORIES.map((cat, i) => ({ cat, score: scores[i]! })).sort(
      (a, b) => b.score - a.score,
    );

    const result: ClassificationResult = {
      topCategory: indexed[0]!.cat,
      topScore: indexed[0]!.score,
      secondScore: indexed[1]?.score ?? 0,
      scores: Object.fromEntries(
        indexed.map(({ cat, score }) => [cat, score]),
      ) as Record<Category, number>,
    };

    logger.info(
      `[CLIP] topCategory: ${result.topCategory}, topScore: ${result.topScore.toFixed(2)}, secondScore: ${result.secondScore.toFixed(2)}`,
    );

    return result;
  }

  /**
   * Run CLIP inference: image + all N category texts in a single forward pass.
   * Returns image_embeds (512-dim, L2 normalized) and classification result.
   *
   * Strategy: pass pixel_values[1,3,224,224] and input_ids[N,77] together.
   * The model produces logits_per_image[1,N] — the correct CLIP similarity
   * with temperature scaling already applied.
   */
  async getClassification(imageBuffer: Buffer): Promise<{
    embedding: Float32Array;
    classification: ClassificationResult | null;
  }> {
    if (!this.session || !this.ort) {
      throw new Error("CLIP model not initialized");
    }

    const pixelData = await this._preprocessImage(imageBuffer);
    const feeds: Record<string, unknown> = {
      pixel_values: new this.ort.Tensor("float32", pixelData, [1, 3, IMG_SIZE, IMG_SIZE]),
    };

    if (this.canClassify) {
      // Stack all N category token sequences into batch inputs [N, 77]
      const N = CATEGORIES.length;
      const allInputIds = new BigInt64Array(N * MAX_SEQ_LEN);
      const allAttentionMasks = new BigInt64Array(N * MAX_SEQ_LEN);
      for (let i = 0; i < N; i++) {
        allInputIds.set(this.categoryTokens[i]!.inputIds, i * MAX_SEQ_LEN);
        allAttentionMasks.set(this.categoryTokens[i]!.attentionMask, i * MAX_SEQ_LEN);
      }
      feeds["input_ids"] = new this.ort.Tensor("int64", allInputIds, [N, MAX_SEQ_LEN]);
      feeds["attention_mask"] = new this.ort.Tensor("int64", allAttentionMasks, [N, MAX_SEQ_LEN]);
    } else if (this.hasTextInputs) {
      // Combined model but no category tokens — provide minimal dummy text
      const inputIds = new BigInt64Array(MAX_SEQ_LEN).fill(0n);
      const attentionMask = new BigInt64Array(MAX_SEQ_LEN).fill(0n);
      inputIds[0] = BigInt(SOT_ID);
      inputIds[1] = BigInt(EOT_ID);
      attentionMask[0] = 1n;
      attentionMask[1] = 1n;
      feeds["input_ids"] = new this.ort.Tensor("int64", inputIds, [1, MAX_SEQ_LEN]);
      feeds["attention_mask"] = new this.ort.Tensor("int64", attentionMask, [1, MAX_SEQ_LEN]);
    }

    const outputs = await this.session.run(feeds);

    // Extract image embedding
    const imageEmbedsKey = this.hasImageEmbeds
      ? "image_embeds"
      : this.session.outputNames[0]!;
    const imageEmbedsOutput = outputs[imageEmbedsKey];
    if (!imageEmbedsOutput) {
      throw new Error(
        `CLIP output '${imageEmbedsKey}' missing. Available: ${Object.keys(outputs).join(", ")}`,
      );
    }
    const embedding = l2Normalize(new Float32Array(imageEmbedsOutput.data));
    logger.debug({ dims: embedding.length }, "[CLIP] Image embedding extracted");

    // Extract classification from logits_per_image
    let classification: ClassificationResult | null = null;
    if (this.canClassify && this.hasLogitsPerImage) {
      const logitsOutput = outputs["logits_per_image"];
      if (logitsOutput) {
        classification = this._buildClassification(logitsOutput.data);
      }
    }

    return { embedding, classification };
  }

  /**
   * Encode a text query into a 512-dim L2-normalized embedding.
   * Runs a single forward pass with dummy image + 1 text, extracts text_embeds.
   * Used for semantic vector search against stored photo embeddings.
   */
  async getTextEmbedding(text: string): Promise<Float32Array | null> {
    if (!this.session || !this.ort || !this.hasTextInputs || !this.tokenizer) {
      logger.warn("[CLIP] getTextEmbedding: model or tokenizer not available");
      return null;
    }

    const { inputIds, attentionMask } = this.tokenizer.encode(text);

    // Dummy neutral image: pixel value ~127 normalizes to ~0 for CLIP
    const dummyPixels = new Float32Array(3 * IMG_SIZE * IMG_SIZE).fill(0);

    const feeds: Record<string, unknown> = {
      pixel_values: new this.ort.Tensor("float32", dummyPixels, [1, 3, IMG_SIZE, IMG_SIZE]),
      input_ids: new this.ort.Tensor("int64", inputIds, [1, MAX_SEQ_LEN]),
      attention_mask: new this.ort.Tensor("int64", attentionMask, [1, MAX_SEQ_LEN]),
    };

    const outputs = await this.session.run(feeds);
    const textEmbedsOutput = outputs["text_embeds"];
    if (!textEmbedsOutput) {
      logger.warn("[CLIP] text_embeds output missing");
      return null;
    }

    return l2Normalize(new Float32Array(textEmbedsOutput.data));
  }

  /**
   * Kept for backward compatibility with queue.ts.
   * Returns only the image embedding (classification is dropped).
   */
  async getEmbedding(imageBuffer: Buffer): Promise<Float32Array> {
    const { embedding } = await this.getClassification(imageBuffer);
    return embedding;
  }

  /**
   * Kept for backward compatibility with queue.ts.
   * The embedding argument is ignored; classification is now done during getClassification().
   * Always returns null (queue.ts should call getClassification instead).
   */
  async classify(_embedding: Float32Array): Promise<ClassificationResult | null> {
    return null;
  }
}

const MAX_SEQ_LEN = 77;
const SOT_ID = 49406;
const EOT_ID = 49407;

// ─── Smart Routing Logic ───────────────────────────────────────────────────────
export function evaluateGeminiRouting(
  classification: ClassificationResult | null,
  skipGemini = false,
): GeminiRoutingDecision {
  if (skipGemini) {
    return { shouldCall: false, reason: "skip_gemini_flag" };
  }

  // No CLIP result → always call Gemini
  if (!classification) {
    return {
      shouldCall: true,
      reason: "no_clip_classification — CLIP unavailable or no text embeddings",
    };
  }

  const { topCategory, topScore, secondScore } = classification;
  const gap = topScore - secondScore;

  // Condition A: Low confidence (topScore < 0.7)
  if (topScore < CONFIDENCE_THRESHOLD) {
    logger.info(
      `[ROUTING] 조건 A 충족 (신뢰도 ${topScore.toFixed(2)}) → Gemini 호출`,
    );
    return {
      shouldCall: true,
      reason: `condition_A_low_confidence(top=${topScore.toFixed(3)}<${CONFIDENCE_THRESHOLD})`,
    };
  }

  // Condition B: Ambiguous top-1 vs top-2 (gap < 0.15)
  if (gap < AMBIGUITY_GAP) {
    logger.info(
      `[ROUTING] 조건 B 충족 (간격 ${gap.toFixed(2)}) → Gemini 호출`,
    );
    return {
      shouldCall: true,
      reason: `condition_B_ambiguous(gap=${gap.toFixed(3)}<${AMBIGUITY_GAP})`,
    };
  }

  // Condition C: Document / screen capture category (needs OCR)
  if (DOCUMENT_CATEGORIES.has(topCategory)) {
    logger.info(
      `[ROUTING] 조건 C 충족 (카테고리=${topCategory}, OCR 필요) → Gemini 호출`,
    );
    return {
      shouldCall: true,
      reason: `condition_C_document_category(${topCategory})`,
    };
  }

  // All conditions clear → skip Gemini
  logger.info(
    `[ROUTING] 조건 불충족 → Gemini 스킵, CLIP 결과만 저장` +
      ` (cat=${topCategory}, score=${topScore.toFixed(2)}, gap=${gap.toFixed(2)})`,
  );
  return {
    shouldCall: false,
    reason: `all_clear(top=${topScore.toFixed(3)},cat=${topCategory},gap=${gap.toFixed(3)})`,
  };
}

// ─── Gemini Service ───────────────────────────────────────────────────────────
// ─── Gemini Service Configuration ──────────────────────────────────────────────
const ANALYSIS_PROMPT = `이 사진을 분석하고 아래 JSON 형식으로만 응답하세요. JSON 외 다른 텍스트는 절대 포함하지 마세요.

{
  "description": "사진에 대한 2~3문장 한국어 설명",
  "tags": ["핵심태그1", "핵심태그2", "핵심태그3"],
  "category": "음식|풍경|문서|사람|동물|사물|화면캡처|기타 중 정확히 하나",
  "text_in_image": "사진 속 텍스트 전문 (텍스트가 없으면 null)",
  "language_detected": "한국어|영어|null 중 하나"
}`;

const GEMINI_DIRECT_API_KEY = process.env["GEMINI_API_KEY"];
const GEMINI_INTEGRATION_BASE_URL = process.env["AI_INTEGRATIONS_GEMINI_BASE_URL"];
const GEMINI_INTEGRATION_API_KEY = process.env["AI_INTEGRATIONS_GEMINI_API_KEY"];

const GEMINI_USE_INTEGRATION = !!(
  GEMINI_INTEGRATION_BASE_URL &&
  GEMINI_INTEGRATION_BASE_URL.trim() !== "" &&
  GEMINI_INTEGRATION_API_KEY &&
  GEMINI_INTEGRATION_API_KEY.trim() !== ""
);

const GEMINI_MODEL = "models/gemini-2.5-flash-lite";


class GeminiService {
  private _client: GoogleGenAI | null = null;

  private get client(): GoogleGenAI {
    if (!this._client) {
      if (GEMINI_USE_INTEGRATION) {
        this._client = new GoogleGenAI({
          apiKey: GEMINI_INTEGRATION_API_KEY!,
          httpOptions: { apiVersion: "", baseUrl: GEMINI_INTEGRATION_BASE_URL! },
        });
        logger.info({ model: GEMINI_MODEL }, "[Gemini] Replit 모드로 초기화");
      } else if (GEMINI_DIRECT_API_KEY) {
        this._client = new GoogleGenAI({ apiKey: GEMINI_DIRECT_API_KEY });
        logger.info({ model: GEMINI_MODEL }, "[Gemini] 개인 API Key 모드로 초기화");
      } else {
        throw new Error("[Gemini] API Key가 없습니다. .env를 확인하세요.");
      }
    }
    return this._client;
  }

  async analyzeImage(
    imageBuffer: Buffer,
    mimeType = "image/jpeg",
  ): Promise<GeminiAnalysisResult> {
    logger.info({ model: GEMINI_MODEL }, "[Gemini] 분석 시작");

    const response = await this.client.models.generateContent({
      model: GEMINI_MODEL,
      contents: [
        {
          role: "user",
          parts: [
            {
              inlineData: {
                data: imageBuffer.toString("base64"),
                mimeType,
              },
            },
            { text: ANALYSIS_PROMPT },
          ],
        },
      ],
      config: {
        responseMimeType: "application/json",
        temperature: 0.2,
        maxOutputTokens: 8192,
      },
    });

    const text = (response.text ?? "").trim();
    if (!text) throw new Error("Gemini 응답이 비어있습니다.");

    const cleaned = text
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();

    let parsed: unknown;
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      throw new Error(`Gemini가 JSON이 아닌 응답을 반환했습니다: ${cleaned.slice(0, 300)}`);
    }

    const result = this.validate(parsed);
    logger.info({ category: result.category, tags: result.tags }, "[Gemini] 분석 완료");
    return result;
  }

  private validate(raw: unknown): GeminiAnalysisResult {
    if (typeof raw !== "object" || raw === null) {
      throw new Error("Gemini 결과가 객체가 아닙니다.");
    }
    const r = raw as Record<string, unknown>;
    return {
      description: typeof r["description"] === "string" ? r["description"] : "",
      tags: Array.isArray(r["tags"])
        ? (r["tags"] as unknown[]).filter((t): t is string => typeof t === "string")
        : [],
      category: typeof r["category"] === "string" ? r["category"] : "기타",
      text_in_image: typeof r["text_in_image"] === "string" ? r["text_in_image"] : null,
      language_detected: typeof r["language_detected"] === "string" ? r["language_detected"] : null,
    };
  }
}
  




// ─── Search Intent ────────────────────────────────────────────────────────────
export interface SearchIntent {
  startDate: string | null;
  endDate: string | null;
  location: string | null;
  keywords: string[];
  category: string | null;
  clipQuery: string | null;
  searchVectorRequired: boolean;
}

const INTENT_PROMPT = `사용자의 사진 검색 질문을 분석하여 아래 JSON 형식으로만 응답하세요. JSON 외 다른 텍스트는 절대 포함하지 마세요.

{
  "startDate": "YYYY-MM-DD 또는 null",
  "endDate": "YYYY-MM-DD 또는 null",
  "location": "지명 또는 null",
  "keywords": ["검색어1", "검색어2"],
  "category": "음식|풍경|문서|사람|동물|사물|화면캡처|기타 중 하나 또는 null",
  "clipQuery": "CLIP 모델용 영어 검색 구문",
  "searchVectorRequired": true
}

규칙:
- 오늘 날짜: ${new Date().toISOString().slice(0, 10)}
- 날짜 표현(작년, 이번 달, 2~4월 등)이 있으면 startDate/endDate를 설정.
- 장소(지명)는 location에 한국어로 설정하고 keywords에도 포함. (일반 장소명 '카페', '집' 등은 location: null).

[중요 - 검색 품질 최적화]
1. category 결정:
   - 영수증, 필기, 책, 문제집, 공지사항 캡처 등 글자가 중심인 사진은 무조건 '문서'로 분류.
   - 강아지, 고양이 등 생명체는 무조건 '동물'로 분류. (문서와 절대 혼동 금지)
   - 만약 질문이 "강아지 사진"이면 category는 반드시 "동물"이어야 함.

2. clipQuery 생성:
   - 'a photo of ...' 형식을 유지하되, 대상의 '시각적 특징'을 포함할 것.
   - 동물 검색 시: "a photo of a [동물종류] with fur and features of a living creature" (영수증과의 혼동 방지)
   - 문서 검색 시: "a photo of a document, receipt, or text-heavy paper"

3. keywords 확장:
   - 사용자가 입력한 단어 외에 시스템이 필터링에 활용할 수 있는 상위 개념을 1개 이상 추가.
   - 예: "강아지" -> ["강아지", "반려동물", "강아지 사진"]
   - 예: "영수증" -> ["영수증", "결제 내역", "문서"]

4. 복합 질문 처리:
   - '장소'와 '인물'이 같이 나오면 장소의 특징(테이블, 인테리어 등)을 clipQuery에 우선 반영.
`;

// ─── Exports ──────────────────────────────────────────────────────────────────
export const clipService = ClipService.getInstance();
export const geminiService = new GeminiService();

export async function parseSearchIntent(query: string): Promise<SearchIntent> {
  const client = (geminiService as unknown as { client: GoogleGenAI }).client;
  const model = "models/gemini-2.5-flash-lite";

  const response = await client.models.generateContent({
    model,
    contents: [{ role: "user", parts: [{ text: `${INTENT_PROMPT}\n\n검색 질문: "${query}"` }] }],
    config: { responseMimeType: "application/json", temperature: 0.1 },
  });

  const text = (response.text ?? "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const parsed = JSON.parse(text) as Partial<SearchIntent>;

  return {
  startDate: typeof parsed.startDate === "string" && parsed.startDate !== "null" ? parsed.startDate : null,
  endDate: typeof parsed.endDate === "string" && parsed.endDate !== "null" ? parsed.endDate : null,
  location: typeof parsed.location === "string" && parsed.location !== "null" ? parsed.location : null,  // 추가
  keywords: Array.isArray(parsed.keywords) ? (parsed.keywords as unknown[]).filter((k): k is string => typeof k === "string") : [],
  category: typeof parsed.category === "string" && parsed.category !== "null" ? parsed.category : null,
  clipQuery: typeof (parsed as Partial<SearchIntent>).clipQuery === "string" ? (parsed as Partial<SearchIntent>).clipQuery! : null,
  searchVectorRequired: parsed.searchVectorRequired !== false,
  };
}
