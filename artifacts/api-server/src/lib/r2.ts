import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { Readable } from "node:stream";
import { logger } from "./logger";

function requireEnv(key: string): string {
  const val = process.env[key];
  if (!val) throw new Error(`Missing required environment variable: ${key}`);
  return val;
}

export const r2Client = new S3Client({
  region: "auto",
  endpoint: `https://${requireEnv("R2_ACCOUNT_ID")}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: requireEnv("R2_ACCESS_KEY_ID"),
    secretAccessKey: requireEnv("R2_SECRET_ACCESS_KEY"),
  },
});

const BUCKET = process.env["R2_BUCKET_NAME"] ?? "";
const PUBLIC_URL = (process.env["R2_PUBLIC_URL"] ?? "").replace(/\/$/, "");

export interface UploadResult {
  storageKey: string;
  storageUrl: string;
}

export async function uploadToR2(
  buffer: Buffer,
  key: string,
  contentType: string,
): Promise<UploadResult> {
  const command = new PutObjectCommand({
    Bucket: BUCKET,
    Key: key,
    Body: buffer,
    ContentType: contentType,
    CacheControl: "public, max-age=31536000, immutable",
  });

  await r2Client.send(command);

  const storageUrl = `${PUBLIC_URL}/${key}`;
  logger.info({ key, contentType }, "Uploaded file to R2");

  return { storageKey: key, storageUrl };
}

export async function deleteFromR2(key: string): Promise<void> {
  const command = new DeleteObjectCommand({ Bucket: BUCKET, Key: key });
  await r2Client.send(command);
  logger.info({ key }, "Deleted file from R2");
}

export async function deleteManyFromR2(
  keys: string[],
  options?: { chunkSize?: number },
): Promise<{ deleted: number; requested: number }> {
  const requested = keys.length;
  const uniqueKeys = Array.from(new Set(keys.filter(Boolean)));
  if (uniqueKeys.length === 0) return { deleted: 0, requested };

  const chunkSize = Math.max(1, options?.chunkSize ?? 900); // S3 DeleteObjects: max 1000
  let deleted = 0;

  for (let i = 0; i < uniqueKeys.length; i += chunkSize) {
    const chunk = uniqueKeys.slice(i, i + chunkSize);
    const command = new DeleteObjectsCommand({
      Bucket: BUCKET,
      Delete: {
        Objects: chunk.map((Key) => ({ Key })),
        Quiet: true,
      },
    });

    const resp = await r2Client.send(command);
    const errors = resp.Errors?.length ?? 0;
    // Quiet 모드면 Deleted가 비어 있을 수 있으므로, 에러를 제외한 나머지를 성공으로 간주
    deleted += Math.max(0, chunk.length - errors);
    if (errors > 0) {
      logger.warn({ errors, sample: resp.Errors?.slice(0, 3) }, "R2 delete had errors");
    }
    logger.info({ chunkSize: chunk.length, errors }, "Deleted chunk from R2");
  }

  return { deleted, requested };
}

export function getPublicUrl(key: string): string {
  return `${PUBLIC_URL}/${key}`;
}

export async function downloadFromR2(key: string): Promise<Buffer> {
  const command = new GetObjectCommand({ Bucket: BUCKET, Key: key });
  const response = await r2Client.send(command);

  if (!response.Body) {
    throw new Error(`Empty response body when downloading R2 key: ${key}`);
  }

  const stream = response.Body as Readable;
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  }

  const buffer = Buffer.concat(chunks);
  logger.info({ key, bytes: buffer.length }, "Downloaded file from R2");
  return buffer;
}

export async function getPresignedUploadUrl(
  key: string,
  contentType: string,
  expiresIn = 300,
): Promise<string> {
  const command = new PutObjectCommand({
    Bucket: BUCKET,
    Key: key,
    ContentType: contentType,
  });
  return getSignedUrl(r2Client, command, { expiresIn });
}
