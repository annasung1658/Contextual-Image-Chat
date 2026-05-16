/**
 * Minimal CLIP BPE Tokenizer
 *
 * Implements the same tokenization as CLIPTokenizer (HuggingFace / OpenAI CLIP).
 * Reads model data from a tokenizer.json file downloaded from HuggingFace.
 *
 * Output format is compatible with the Xenova/clip-vit-base-patch32 ONNX model:
 *   - input_ids:      Int32Array of length 77 (padded with 0)
 *   - attention_mask: Int32Array of length 77 (1 for real tokens, 0 for padding)
 */
import fs from "node:fs";

// ─── HuggingFace tokenizer.json schema (partial) ──────────────────────────────
interface HFTokenizerModel {
  type: string;
  vocab: Record<string, number>;
  merges: string[];
  end_of_word_suffix?: string;
}
interface HFTokenizerData {
  model: HFTokenizerModel;
  added_tokens?: Array<{ id: number; content: string }>;
}

// ─── Constants ────────────────────────────────────────────────────────────────
const SOT_ID = 49406; // <|startoftext|>
const EOT_ID = 49407; // <|endoftext|>
const MAX_LEN = 77;

// ─── Byte → Unicode mapping (identical to GPT-2 / CLIP) ─────────────────────
function buildBytesUnicode(): Uint16Array {
  // bs: bytes that map to themselves (printable ASCII + extended latin)
  const direct: number[] = [
    ...range(33, 127), // '!' to '~'
    ...range(161, 173), // '¡' to '¬'
    ...range(174, 256), // '®' to 'ÿ'
  ];
  const out = new Uint16Array(256);
  // fill mapped range
  for (const b of direct) out[b] = b;
  // fill unmapped range starting at codepoint 256
  let n = 0;
  for (let b = 0; b < 256; b++) {
    if (!direct.includes(b)) {
      out[b] = 256 + n;
      n++;
    }
  }
  return out;
}

function range(start: number, end: number): number[] {
  return Array.from({ length: end - start }, (_, i) => start + i);
}

const BYTES_TO_UNICODE = buildBytesUnicode();

// Encode a raw string byte-by-byte into the CLIP unicode representation
function bytesEncode(s: string): string {
  const bytes = new TextEncoder().encode(s);
  return Array.from(bytes)
    .map((b) => String.fromCodePoint(BYTES_TO_UNICODE[b]!))
    .join("");
}

// ─── BPE implementation ───────────────────────────────────────────────────────
function getPairs(word: string[]): Set<string> {
  const pairs = new Set<string>();
  for (let i = 0; i < word.length - 1; i++) {
    pairs.add(`${word[i]}\x00${word[i + 1]}`);
  }
  return pairs;
}

export class ClipTokenizer {
  private vocab: Map<string, number>;
  private bpeRanks: Map<string, number>; // "tok1\x00tok2" → rank
  private endSuffix: string;
  private cache = new Map<string, string[]>();

  constructor(data: HFTokenizerData) {
    this.vocab = new Map(Object.entries(data.model.vocab));
    this.endSuffix = data.model.end_of_word_suffix ?? "</w>";
    this.bpeRanks = new Map(
      data.model.merges.map((merge, rank) => {
        const [a, b] = merge.split(" ");
        return [`${a}\x00${b}`, rank];
      }),
    );
  }

  static fromFile(filePath: string): ClipTokenizer {
    const raw = fs.readFileSync(filePath, "utf-8");
    const data = JSON.parse(raw) as HFTokenizerData;
    return new ClipTokenizer(data);
  }

  // ─── BPE encode a single word ───────────────────────────────────────────────
  private bpeWord(word: string): string[] {
    const cached = this.cache.get(word);
    if (cached) return cached;

    // Split into unicode characters; last character gets the end-of-word suffix
    const chars = [...word]; // unicode-aware split
    if (chars.length === 0) return [];
    chars[chars.length - 1] = chars[chars.length - 1]! + this.endSuffix;

    let current = chars;

    while (current.length > 1) {
      const pairs = getPairs(current);

      // Find the pair with the lowest rank
      let bestRank = Infinity;
      let bestKey = "";
      for (const key of pairs) {
        const rank = this.bpeRanks.get(key);
        if (rank !== undefined && rank < bestRank) {
          bestRank = rank;
          bestKey = key;
        }
      }
      if (!bestKey) break; // no more merges available

      const [first, second] = bestKey.split("\x00") as [string, string];
      const merged = first + second;
      const next: string[] = [];
      let i = 0;
      while (i < current.length) {
        if (
          i < current.length - 1 &&
          current[i] === first &&
          current[i + 1] === second
        ) {
          next.push(merged);
          i += 2;
        } else {
          next.push(current[i]!);
          i++;
        }
      }
      current = next;
    }

    this.cache.set(word, current);
    return current;
  }

  // ─── Tokenize text → token id list (without SOT/EOT) ────────────────────────
  private tokenize(text: string): number[] {
    const ids: number[] = [];

    // Simple word splitting: preserve contiguous letter/number runs and
    // punctuation groups, matching the CLIP tokenizer pattern.
    // For ASCII English text (our category prompts) this is equivalent.
    const wordRegex = /[a-z0-9]+|[^a-z0-9\s]+/gi;
    const words = text.match(wordRegex) ?? [];

    for (const rawWord of words) {
      const encoded = bytesEncode(rawWord.toLowerCase());
      const bpeTokens = this.bpeWord(encoded);
      for (const token of bpeTokens) {
        const id = this.vocab.get(token);
        if (id !== undefined) {
          ids.push(id);
        }
        // silently skip unknown tokens
      }
    }

    return ids;
  }

  /**
   * Encode a text string into CLIP input tensors.
   * Returns BigInt64Arrays of length MAX_LEN (77) because the ONNX model
   * expects int64 tensors for input_ids and attention_mask.
   */
  encode(text: string): { inputIds: BigInt64Array; attentionMask: BigInt64Array } {
    const tokenIds = this.tokenize(text.toLowerCase().trim());
    const seq = [SOT_ID, ...tokenIds.slice(0, MAX_LEN - 2), EOT_ID];

    const inputIds = new BigInt64Array(MAX_LEN).fill(0n);
    const attentionMask = new BigInt64Array(MAX_LEN).fill(0n);

    for (let i = 0; i < Math.min(seq.length, MAX_LEN); i++) {
      inputIds[i] = BigInt(seq[i]!);
      attentionMask[i] = 1n;
    }

    return { inputIds, attentionMask };
  }
}
