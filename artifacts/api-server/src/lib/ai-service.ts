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
  keywords: string[];
  category: string | null;
  clipQuery: string | null;
  searchVectorRequired: boolean;
}

const INTENT_PROMPT = `사용자의 사진 검색 질문을 분석하여 아래 JSON 형식으로만 응답하세요. JSON 외 다른 텍스트는 절대 포함하지 마세요.

{
  "startDate": "YYYY-MM-DD 또는 null",
  "endDate": "YYYY-MM-DD 또는 null",
  "keywords": ["검색어1", "검색어2"],
  "category": "음식|풍경|문서|사람|동물|사물|화면캡처|기타 중 하나 또는 null",
  "clipQuery": "CLIP 모델용 영어 검색 구문 (예: 'a photo of a dog playing')",
  "searchVectorRequired": true
}

규칙:
- 날짜 표현(작년, 이번 달, 2024년 등)이 있으면 startDate/endDate를 설정. 없으면 null.
- keywords는 사진에서 찾아야 할 핵심 개념들 (한국어).
- clipQuery는 CLIP 이미지-텍스트 모델용 영어 설명문 (항상 'a photo of ...' 형태, 영어만).
- searchVectorRequired는 의미론적 검색이 필요할 때 true (거의 항상 true).
- 오늘 날짜: ${new Date().toISOString().slice(0, 10)}`;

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
    keywords: Array.isArray(parsed.keywords) ? (parsed.keywords as unknown[]).filter((k): k is string => typeof k === "string") : [],
    category: typeof parsed.category === "string" && parsed.category !== "null" ? parsed.category : null,
    clipQuery: typeof (parsed as Partial<SearchIntent>).clipQuery === "string" ? (parsed as Partial<SearchIntent>).clipQuery! : null,
    searchVectorRequired: parsed.searchVectorRequired !== false,
  };
}

// ─── Photo Metadata Edit Intent (Structured Outputs) ──────────────────────────
export type PhotoUpdateMode = "APPEND" | "OVERWRITE";
export type PhotoUpdateTargetField = "locationName" | "searchKeywords" | "description";

export type PhotoEditIntent =
  | {
      action: "UPDATE_METADATA";
      targetField: PhotoUpdateTargetField;
      updateValue: string | string[];
      mode: PhotoUpdateMode;
      confidence: number; // 0~1
      reason: string;
    }
  | {
      action: "DELETE_BY_FILTER";
      filters: {
        date: string | null; // YYYY-MM-DD
        locationName: string | null;
      };
      confidence: number; // 0~1
      reason: string;
    }
  | {
      action: "NONE";
      confidence: number; // 0~1
      reason: string;
    };

const PHOTO_EDIT_INTENT_PROMPT = `너는 사진 앱의 "메타데이터 편집/삭제 명령" 파서다.
사용자 발화를 읽고, 아래 JSON 형식으로만 응답해라. JSON 외 텍스트는 절대 포함하지 마라.

목표:
- 사용자가 사진 메타데이터를 "수정/추가" 하려는 의도가 있으면 action="UPDATE_METADATA"를 반환한다.
- 사용자가 조건에 맞는 사진들을 "일괄 삭제" 하려는 의도가 있으면 action="DELETE_BY_FILTER"를 반환한다.
- 아니면 action="NONE"을 반환한다.

지원 필드:
- locationName: 위치명(예: "성수동", "역삼동")
- searchKeywords: 태그/키워드 배열(예: ["종강","여행"])
- description: 사진 설명(2~3문장 정도)
- filters: 삭제 필터 { date, locationName }

중요 규칙(정제/산티타이징):
- 감탄/부사/군더더기(예: "대박이지?", "좀", "완전", "~했어", "같아", "해줘", "바꿔줘")는 모두 제거하고
  오직 "업데이트 값"에 해당하는 핵심 명사/구만 추출해라.
- 따옴표, 괄호, 이모지 같은 장식은 제거해라.
- updateValue는 최소한의 데이터만: 위치는 문자열 1개, 태그는 문자열(1개) 또는 문자열 배열.

mode 규칙:
- "추가", "더해", "넣어", "붙여"는 APPEND
- "바꿔", "수정", "~로", "대신"은 OVERWRITE
- 애매하면 OVERWRITE

타겟 필드 판정:
- 위치/장소/어디/동/역/구/시/군/지역 → locationName
- 태그/키워드/해시태그/# → searchKeywords
- 설명/캡션/소개/내용 → description

삭제(DELETE_BY_FILTER) 규칙:
- "삭제", "지워", "지워줘", "없애", "전부 삭제", "다 지워" 등의 표현은 삭제 의도다.
- filters는 아래 형태로만 반환한다:
  { "date": "YYYY-MM-DD 또는 null", "locationName": "문자열 또는 null" }
- 날짜 정제 규칙(현재 기준일: ${new Date().toISOString().slice(0, 10)}):
  - "2026년 4월 20일" → "2026-04-20"
  - "6월 20일" → "2026-06-20" (연도 생략 시 현재 연도 적용)
  - "20일" → "2026-06-20" (연/월 생략 시 현재 연/월 적용)
  - 날짜를 확정할 수 없으면 null
- 위치 정제 규칙:
  - "성수동에서 찍은 사진" → locationName="성수동"
  - 군더더기는 제거하고 지명만 남겨라
- 안전: 삭제 필터가 둘 다 null이면 action="NONE"을 반환한다.

출력 JSON 스키마(반드시 이 키만):
{
  "action": "UPDATE_METADATA" | "DELETE_BY_FILTER" | "NONE",
  "targetField": "locationName" | "searchKeywords" | "description",
  "updateValue": string | string[],
  "mode": "APPEND" | "OVERWRITE",
  "filters": { "date": string | null, "locationName": string | null },
  "confidence": number,
  "reason": string
}

예시:
- 입력: "이 사진 위치 역삼동이 아니라 성수동으로 바꿔줘"
  출력: {"action":"UPDATE_METADATA","targetField":"locationName","updateValue":"성수동","mode":"OVERWRITE","confidence":0.9,"reason":"location overwrite"}
- 입력: "태그에 '종강' 추가해줘. 대박이지?"
  출력: {"action":"UPDATE_METADATA","targetField":"searchKeywords","updateValue":"종강","mode":"APPEND","confidence":0.9,"reason":"tag append"}
- 입력: "2026년 4월 20일 사진 전부 삭제해줘"
  출력: {"action":"DELETE_BY_FILTER","targetField":"description","updateValue":"","mode":"OVERWRITE","filters":{"date":"2026-04-20","locationName":null},"confidence":0.9,"reason":"delete by date"}
- 입력: "성수동에서 찍은 사진 다 지워줘"
  출력: {"action":"DELETE_BY_FILTER","targetField":"description","updateValue":"","mode":"OVERWRITE","filters":{"date":null,"locationName":"성수동"},"confidence":0.9,"reason":"delete by location"}
- 입력: "그냥 오늘 날씨 어때?"
  출력: {"action":"NONE","targetField":"description","updateValue":"","mode":"OVERWRITE","filters":{"date":null,"locationName":null},"confidence":0.1,"reason":"not an edit command"}`;

function parseJsonFromGeminiText(text: string): unknown {
  const cleaned = (text ?? "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  return JSON.parse(cleaned);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0;
}

function normalizeUpdateValue(v: unknown): string | string[] {
  if (Array.isArray(v)) {
    const arr = v
      .filter((x): x is string => typeof x === "string")
      .map((s) => s.trim())
      .filter(Boolean);
    return arr;
  }
  if (typeof v === "string") return v.trim();
  return "";
}

export async function parsePhotoEditIntent(
  userMessage: string,
): Promise<PhotoEditIntent> {
  const client = (geminiService as unknown as { client: GoogleGenAI }).client;
  const model = "models/gemini-2.5-flash"; // 요구사항: 2.5 Flash

  const response = await client.models.generateContent({
    model,
    contents: [
      {
        role: "user",
        parts: [{ text: `${PHOTO_EDIT_INTENT_PROMPT}\n\n입력: "${userMessage}"` }],
      },
    ],
    config: {
      responseMimeType: "application/json",
      temperature: 0.0,
      maxOutputTokens: 1024,
    },
  });

  const raw = (response.text ?? "").trim();
  const parsed = parseJsonFromGeminiText(raw) as Record<string, unknown>;

  const action = parsed["action"];
  const confidenceRaw = parsed["confidence"];
  const confidence =
    typeof confidenceRaw === "number"
      ? Math.max(0, Math.min(1, confidenceRaw))
      : 0.0;
  const reason = typeof parsed["reason"] === "string" ? parsed["reason"] : "";

  if (action === "DELETE_BY_FILTER") {
    const rawFilters = (parsed["filters"] ?? {}) as Record<string, unknown>;
    const date = typeof rawFilters["date"] === "string" ? rawFilters["date"] : null;
    const locationName =
      typeof rawFilters["locationName"] === "string"
        ? rawFilters["locationName"].trim()
        : null;

    const normalizedDate =
      date && /^\d{4}-\d{2}-\d{2}$/.test(date.trim()) ? date.trim() : null;
    const normalizedLocation =
      locationName && locationName.length > 0 ? locationName : null;

    if ((!normalizedDate && !normalizedLocation) || confidence < 0.5) {
      return {
        action: "NONE",
        confidence: Math.min(confidence, 0.49),
        reason: "delete_filter_empty_or_low_confidence",
      };
    }

    return {
      action: "DELETE_BY_FILTER",
      filters: {
        date: normalizedDate,
        locationName: normalizedLocation,
      },
      confidence,
      reason: reason || "delete_by_filter",
    };
  }

  if (action === "NONE") {
    return {
      action: "NONE",
      confidence,
      reason: reason || "no_edit_intent",
    };
  }

  const targetField = parsed["targetField"];
  const mode = parsed["mode"];

  const normalizedMode: PhotoUpdateMode =
    mode === "APPEND" || mode === "OVERWRITE" ? mode : "OVERWRITE";

  const normalizedTarget: PhotoUpdateTargetField =
    targetField === "locationName" ||
    targetField === "searchKeywords" ||
    targetField === "description"
      ? targetField
      : "description";

  const updateValue = normalizeUpdateValue(parsed["updateValue"]);

  // 최소 검증: 업데이트 값이 비어있으면 NONE으로 강등
  const valueEmpty =
    (typeof updateValue === "string" && updateValue.trim() === "") ||
    (Array.isArray(updateValue) && updateValue.length === 0);

  if (valueEmpty || !isNonEmptyString(reason) || confidence < 0.4) {
    return {
      action: "NONE",
      confidence: Math.min(confidence, 0.39),
      reason: "low_confidence_or_empty_value",
    };
  }

  return {
    action: "UPDATE_METADATA",
    targetField: normalizedTarget,
    updateValue,
    mode: normalizedMode,
    confidence,
    reason,
  };
}

export function buildPhotoTextForEmbedding(input: {
  description?: string | null;
  searchKeywords?: string[] | null;
  locationName?: string | null;
}): string {
  const keywords = (input.searchKeywords ?? []).filter(Boolean);
  const desc = (input.description ?? "").trim();
  const loc = (input.locationName ?? "").trim();

  // CLIP 텍스트 임베딩은 영어 프롬프트가 유리하지만, 최소 요구사항은 "텍스트 기반 동기화"이므로
  // 키워드를 우선 사용하고, 사용자가 입력한 한국어도 함께 포함한다.
  const core = keywords.join(", ");
  const parts = [
    core ? `a photo of ${core}` : "a photo",
    loc ? `location: ${loc}` : "",
    desc ? `description: ${desc}` : "",
  ].filter(Boolean);

  return parts.join("\n");
}
