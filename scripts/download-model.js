#!/usr/bin/env node
/**
 * CLIP ONNX Model Download Script
 *
 * Downloads Xenova/clip-vit-base-patch32 (quantized) + tokenizer from HuggingFace.
 * Usage: node scripts/download-model.js
 *
 * Output:
 *   models/clip/model_quantized.onnx   (~147 MB)
 *   models/clip/tokenizer.json         (~1 MB)
 */
import https from 'node:https';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const MODEL_DIR = path.join(ROOT, 'models', 'clip');
const HF_BASE =
  'https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/main';

/**
 * Download a URL to a local file with redirect following and progress reporting.
 */
function download(url, dest, label) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = dest + '.tmp';

    let downloaded = 0;
    let total = 0;
    let lastPct = -1;

    function startRequest(currentUrl) {
      // Resolve relative redirect URLs against current URL's origin
      const resolveUrl = (location, base) => {
        if (location.startsWith('http://') || location.startsWith('https://')) {
          return location;
        }
        try {
          return new URL(location, base).href;
        } catch {
          const origin = base.match(/^(https?:\/\/[^/]+)/)?.[1] ?? '';
          return origin + location;
        }
      };

      const client = currentUrl.startsWith('https://') ? https : http;
      const req = client.get(currentUrl, (res) => {
        // Follow redirects
        if (
          (res.statusCode === 301 ||
            res.statusCode === 302 ||
            res.statusCode === 307 ||
            res.statusCode === 308) &&
          res.headers.location
        ) {
          res.resume(); // drain the redirect response body
          startRequest(resolveUrl(res.headers.location, currentUrl));
          return;
        }

        if (res.statusCode !== 200) {
          reject(new Error(`HTTP ${res.statusCode} for ${currentUrl}`));
          return;
        }

        total = parseInt(res.headers['content-length'] ?? '0', 10);
        const file = fs.createWriteStream(tmp);

        res.on('data', (chunk) => {
          downloaded += chunk.length;
          if (total > 0) {
            const pct = Math.floor((downloaded / total) * 100);
            if (pct !== lastPct && pct % 5 === 0) {
              lastPct = pct;
              const mb = (downloaded / 1024 / 1024).toFixed(1);
              const totalMb = (total / 1024 / 1024).toFixed(1);
              process.stdout.write(
                `\r  ${label}: ${pct}%  (${mb} / ${totalMb} MB)   `,
              );
            }
          }
        });

        res.pipe(file);

        res.on('error', (err) => {
          file.destroy();
          try {
            fs.unlinkSync(tmp);
          } catch {}
          reject(err);
        });

        file.on('finish', () => {
          file.close(() => {
            process.stdout.write('\n');
            try {
              fs.renameSync(tmp, dest);
            } catch {
              fs.copyFileSync(tmp, dest);
              fs.unlinkSync(tmp);
            }
            resolve();
          });
        });

        file.on('error', (err) => {
          file.destroy();
          try {
            fs.unlinkSync(tmp);
          } catch {}
          reject(err);
        });
      });

      req.on('error', (err) => {
        try {
          fs.unlinkSync(tmp);
        } catch {}
        reject(err);
      });

      req.setTimeout(60000, () => {
        req.destroy(new Error('Request timed out'));
      });
    }

    startRequest(url);
  });
}

/**
 * Download a file only if it doesn't already exist (or is a leftover .tmp).
 */
async function ensureFile(url, dest, label) {
  // Clean up any leftover .tmp file
  const tmp = dest + '.tmp';
  if (fs.existsSync(tmp)) {
    fs.unlinkSync(tmp);
  }

  if (fs.existsSync(dest) && fs.statSync(dest).size > 0) {
    const sizeMb = (fs.statSync(dest).size / 1024 / 1024).toFixed(1);
    console.log(`  ✓ ${label} already exists (${sizeMb} MB) — skipping`);
    return;
  }

  console.log(`  ↓ Downloading ${label} ...`);
  await download(url, dest, label);
  const sizeMb = (fs.statSync(dest).size / 1024 / 1024).toFixed(1);
  console.log(`  ✓ ${label} saved (${sizeMb} MB)`);
}

async function main() {
  console.log('╔══════════════════════════════════════════════════════╗');
  console.log('║   CLIP ViT-B/32 ONNX Model Downloader               ║');
  console.log('║   Source: Xenova/clip-vit-base-patch32 (HuggingFace) ║');
  console.log('╚══════════════════════════════════════════════════════╝');
  console.log(`\nTarget directory: ${MODEL_DIR}\n`);

  fs.mkdirSync(MODEL_DIR, { recursive: true });

  const modelDest = path.join(MODEL_DIR, 'model_quantized.onnx');
  const tokenizerDest = path.join(MODEL_DIR, 'tokenizer.json');

  await ensureFile(
    `${HF_BASE}/onnx/model_quantized.onnx`,
    modelDest,
    'model_quantized.onnx',
  );

  await ensureFile(
    `${HF_BASE}/tokenizer.json`,
    tokenizerDest,
    'tokenizer.json',
  );

  console.log('\n✅ Download complete!\n');
  console.log('Add these to your .env (or environment secrets):\n');
  console.log(`  CLIP_MODEL_PATH=${modelDest}`);
  console.log(`  CLIP_TOKENIZER_PATH=${tokenizerDest}`);
  console.log('');
}

main().catch((err) => {
  console.error('\n❌ Download failed:', err.message);
  process.exit(1);
});
