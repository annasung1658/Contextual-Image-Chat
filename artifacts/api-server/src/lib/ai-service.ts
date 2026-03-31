import path from "node:path";
import fs from "node:fs";
import sharp from "sharp";
import { GoogleGenerativeAI } from "@google/generative-ai";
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
  "기타",
] as const;
export type Category = (typeof CATEGORIES)[number];

const DOCUMENT_CATEGORIES = new Set<Category>(["문서"]);

// ─── Smart Routing Thresholds ─────────────────────────────────────────────────
const CONFIDENCE_THRESHOLD = 0.7; // Top-1 below this → Gemini
const AMBIGUITY_GAP = 0.15; // Top-1 vs Top-2 gap below this → Gemini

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

// ─── ONNX Session type shim ────────────────────────────────────────────────────
interface OrtSession {
  run(feeds: Record<string, unknown>): Promise<Record<string, { data: Float32Array }>>;
}
interface OrtModule {
  InferenceSession: {
    create(
      path: string,
      options: Record<string, unknown>,
    ): Promise<OrtSession>;
  };
  Tensor: new (type: string, data: Float32Array, dims: number[]) => unknown;
}

// ─── CLIP Service (Singleton) ─────────────────────────────────────────────────
class ClipService {
  private static _inst: ClipService;
  private ort: OrtModule | null = null;
  private session: OrtSession | null = null;
  private categoryEmbeddings: Map<Category, Float32Array> | null = null;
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
    // Step 1: Load onnxruntime-node
    try {
      this.ort = (await import("onnxruntime-node")) as unknown as OrtModule;
      logger.info("[CLIP] onnxruntime-node loaded");
    } catch (err) {
      logger.warn({ err }, "[CLIP] onnxruntime-node unavailable — CLIP disabled");
      return;
    }

    // Step 2: Load ONNX model
    const modelPath =
      process.env["CLIP_MODEL_PATH"] ??
      path.resolve("./models/clip-vit-base-patch32.onnx");

    if (!fs.existsSync(modelPath)) {
      logger.warn(
        { modelPath },
        "[CLIP] Model file not found — CLIP disabled. See docs/WORKER_SETUP.md",
      );
      return;
    }

    try {
      this.session = await this.ort.InferenceSession.create(modelPath, {
        executionProviders: ["cpu"],
        graphOptimizationLevel: "all",
        enableCpuMemArena: false,
        interOpNumThreads: 1,
        intraOpNumThreads: 2,
      });
      logger.info({ modelPath }, "[CLIP] ONNX session created successfully");
    } catch (err) {
      logger.warn({ err, modelPath }, "[CLIP] Failed to create ONNX session — CLIP disabled");
      return;
    }

    // Step 3: Load category embeddings
    const embeddingsPath =
      process.env["CLIP_CATEGORY_EMBEDDINGS_PATH"] ??
      path.resolve("./models/category_embeddings.json");

    if (fs.existsSync(embeddingsPath)) {
      try {
        const raw = JSON.parse(
          fs.readFileSync(embeddingsPath, "utf-8"),
        ) as Record<string, number[]>;
        this.categoryEmbeddings = new Map();
        for (const [cat, vec] of Object.entries(raw)) {
          this.categoryEmbeddings.set(cat as Category, new Float32Array(vec));
        }
        logger.info(
          { categories: [...this.categoryEmbeddings.keys()] },
          "[CLIP] Category embeddings loaded",
        );
      } catch (err) {
        logger.warn({ err }, "[CLIP] Failed to load category embeddings — classification disabled");
      }
    } else {
      logger.warn(
        { embeddingsPath },
        "[CLIP] category_embeddings.json not found — all images will route to Gemini",
      );
    }

    this._ready = true;
  }

  get isAvailable(): boolean {
    return this._ready && this.session !== null;
  }

  private async buildInputTensor(imageBuffer: Buffer): Promise<unknown> {
    if (!this.ort) throw new Error("ONNX runtime not loaded");

    const raw = await sharp(imageBuffer)
      .resize(IMG_SIZE, IMG_SIZE, { fit: "cover", position: "center" })
      .removeAlpha()
      .raw()
      .toBuffer();

    const float32 = new Float32Array(3 * IMG_SIZE * IMG_SIZE);
    const plane = IMG_SIZE * IMG_SIZE;
    for (let i = 0; i < plane; i++) {
      float32[i] = (raw[i * 3]! / 255 - CLIP_MEAN[0]) / CLIP_STD[0];
      float32[plane + i] = (raw[i * 3 + 1]! / 255 - CLIP_MEAN[1]) / CLIP_STD[1];
      float32[2 * plane + i] = (raw[i * 3 + 2]! / 255 - CLIP_MEAN[2]) / CLIP_STD[2];
    }

    return new this.ort.Tensor("float32", float32, [1, 3, IMG_SIZE, IMG_SIZE]);
  }

  async getEmbedding(imageBuffer: Buffer): Promise<Float32Array> {
    if (!this.session || !this.ort) {
      throw new Error("CLIP model not initialized");
    }

    const inputName = process.env["CLIP_MODEL_INPUT_NAME"] ?? "pixel_values";
    const outputName = process.env["CLIP_MODEL_OUTPUT_NAME"] ?? "image_embeds";

    const tensor = await this.buildInputTensor(imageBuffer);
    const outputs = await this.session.run({ [inputName]: tensor });

    const embeds = outputs[outputName];
    if (!embeds) {
      const available = Object.keys(outputs).join(", ");
      throw new Error(
        `ONNX output '${outputName}' not found. Available outputs: ${available}`,
      );
    }

    logger.debug(
      { dims: embeds.data.length },
      "[CLIP] Raw embedding extracted",
    );
    return l2Normalize(embeds.data);
  }

  async classify(
    embedding: Float32Array,
  ): Promise<ClassificationResult | null> {
    if (!this.categoryEmbeddings || this.categoryEmbeddings.size === 0) {
      return null;
    }

    const rawScores = CATEGORIES.map((cat) => {
      const catEmb = this.categoryEmbeddings!.get(cat);
      return catEmb ? dotProduct(embedding, catEmb) : 0;
    });

    const softScores = softmax(rawScores);
    const indexed = CATEGORIES.map((cat, i) => ({
      cat,
      score: softScores[i]!,
    })).sort((a, b) => b.score - a.score);

    return {
      topCategory: indexed[0]!.cat,
      topScore: indexed[0]!.score,
      secondScore: indexed[1]?.score ?? 0,
      scores: Object.fromEntries(
        indexed.map(({ cat, score }) => [cat, score]),
      ) as Record<Category, number>,
    };
  }
}

// ─── Smart Routing Logic ───────────────────────────────────────────────────────
export function evaluateGeminiRouting(
  classification: ClassificationResult | null,
  skipGemini = false,
): GeminiRoutingDecision {
  if (skipGemini) {
    return { shouldCall: false, reason: "skip_gemini_flag" };
  }
  if (!classification) {
    return { shouldCall: true, reason: "no_clip_classification" };
  }

  // Condition 1: Low confidence
  if (classification.topScore < CONFIDENCE_THRESHOLD) {
    return {
      shouldCall: true,
      reason: `low_confidence(top=${classification.topScore.toFixed(3)}<${CONFIDENCE_THRESHOLD})`,
    };
  }

  // Condition 2: Ambiguous top-1 vs top-2
  const gap = classification.topScore - classification.secondScore;
  if (gap < AMBIGUITY_GAP) {
    return {
      shouldCall: true,
      reason: `ambiguous(gap=${gap.toFixed(3)}<${AMBIGUITY_GAP})`,
    };
  }

  // Condition 3: Document/text/screenshot category
  if (DOCUMENT_CATEGORIES.has(classification.topCategory)) {
    return {
      shouldCall: true,
      reason: `document_category(${classification.topCategory})`,
    };
  }

  return {
    shouldCall: false,
    reason: `confident(top=${classification.topScore.toFixed(3)},cat=${classification.topCategory})`,
  };
}

// ─── Gemini Service ───────────────────────────────────────────────────────────
const ANALYSIS_PROMPT = `이 사진을 분석하고 아래 JSON 형식으로만 응답하세요. JSON 외 다른 텍스트는 절대 포함하지 마세요.

{
  "description": "사진에 대한 2~3문장 한국어 설명",
  "tags": ["핵심태그1", "핵심태그2", "핵심태그3"],
  "category": "음식|풍경|문서|사람|동물|사물|기타 중 정확히 하나",
  "text_in_image": "사진 속 텍스트 전문 (텍스트가 없으면 null)",
  "language_detected": "한국어|영어|null 중 하나"
}`;

class GeminiService {
  private _client: GoogleGenerativeAI | null = null;

  private get client(): GoogleGenerativeAI {
    if (!this._client) {
      const apiKey = process.env["GEMINI_API_KEY"];
      if (!apiKey) throw new Error("GEMINI_API_KEY environment variable is not set");
      this._client = new GoogleGenerativeAI(apiKey);
      logger.info("[Gemini] Client initialized with gemini-1.5-flash");
    }
    return this._client;
  }

  async analyzeImage(
    imageBuffer: Buffer,
    mimeType = "image/jpeg",
  ): Promise<GeminiAnalysisResult> {
    const model = this.client.getGenerativeModel({
      model: "gemini-1.5-flash",
    });

    const result = await model.generateContent({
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
      generationConfig: {
        responseMimeType: "application/json",
        temperature: 0.2,
        maxOutputTokens: 1024,
      },
    });

    const text = result.response.text().trim();
    logger.debug({ responseLen: text.length }, "[Gemini] Raw response received");

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(
        `Gemini returned non-JSON response: ${text.slice(0, 300)}`,
      );
    }

    return this.validate(parsed);
  }

  private validate(raw: unknown): GeminiAnalysisResult {
    if (typeof raw !== "object" || raw === null) {
      throw new Error("Gemini result is not an object");
    }
    const r = raw as Record<string, unknown>;
    return {
      description: typeof r["description"] === "string" ? r["description"] : "",
      tags: Array.isArray(r["tags"])
        ? (r["tags"] as unknown[]).filter((t): t is string => typeof t === "string")
        : [],
      category: typeof r["category"] === "string" ? r["category"] : "기타",
      text_in_image:
        typeof r["text_in_image"] === "string" ? r["text_in_image"] : null,
      language_detected:
        typeof r["language_detected"] === "string"
          ? r["language_detected"]
          : null,
    };
  }
}

// ─── Exports ──────────────────────────────────────────────────────────────────
export const clipService = ClipService.getInstance();
export const geminiService = new GeminiService();
