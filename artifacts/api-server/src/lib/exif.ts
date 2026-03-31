import { createRequire } from "node:module";
import { logger } from "./logger";

const require = createRequire(import.meta.url);
const exifr = require("exifr");

export interface ExtractedExif {
  takenAt: Date | null;
  takenAtSource: "exif" | "upload_time";
  latitude: number | null;
  longitude: number | null;
  raw: Record<string, unknown>;
}

export async function extractExif(buffer: Buffer): Promise<ExtractedExif> {
  try {
    const parsed: Record<string, unknown> | null | undefined =
      await exifr.parse(buffer, {
        tiff: true,
        exif: true,
        gps: true,
        icc: false,
        iptc: false,
        jfif: false,
        reviveValues: true,
        translateKeys: true,
        translateValues: true,
      });

    if (!parsed) {
      return emptyExif();
    }

    const takenAt = extractDate(parsed);
    const { latitude, longitude } = extractGps(parsed);

    const raw: Record<string, unknown> = {
      ...(parsed["Make"] != null && { camera_make: parsed["Make"] }),
      ...(parsed["Model"] != null && { camera_model: parsed["Model"] }),
      ...(parsed["ExposureTime"] != null && { exposure_time: parsed["ExposureTime"] }),
      ...(parsed["FNumber"] != null && { f_number: parsed["FNumber"] }),
      ...(parsed["ISO"] != null && { iso: parsed["ISO"] }),
      ...(parsed["FocalLength"] != null && { focal_length: parsed["FocalLength"] }),
      ...(parsed["Orientation"] != null && { orientation: parsed["Orientation"] }),
      ...(latitude != null && { lat: latitude }),
      ...(longitude != null && { lng: longitude }),
      ...(takenAt != null && { taken_at: takenAt.toISOString() }),
    };

    logger.debug(
      { hasDate: takenAt != null, hasGps: latitude != null },
      "EXIF extracted",
    );

    return {
      takenAt,
      takenAtSource: takenAt ? "exif" : "upload_time",
      latitude,
      longitude,
      raw,
    };
  } catch (err) {
    logger.warn({ err }, "EXIF extraction failed, using upload_time");
    return emptyExif();
  }
}

function extractDate(parsed: Record<string, unknown>): Date | null {
  const candidates = [
    parsed["DateTimeOriginal"],
    parsed["DateTimeDigitized"],
    parsed["DateTime"],
    parsed["GPSDateTime"],
  ];

  for (const candidate of candidates) {
    if (candidate instanceof Date && !isNaN(candidate.getTime())) {
      return candidate;
    }
    if (typeof candidate === "string") {
      const normalized = candidate.replace(
        /^(\d{4}):(\d{2}):(\d{2})/,
        "$1-$2-$3",
      );
      const d = new Date(normalized);
      if (!isNaN(d.getTime())) return d;
    }
  }
  return null;
}

function extractGps(
  parsed: Record<string, unknown>,
): { latitude: number | null; longitude: number | null } {
  const lat = parsed["latitude"] ?? parsed["GPSLatitude"];
  const lng = parsed["longitude"] ?? parsed["GPSLongitude"];

  if (typeof lat === "number" && typeof lng === "number") {
    return { latitude: lat, longitude: lng };
  }
  return { latitude: null, longitude: null };
}

function emptyExif(): ExtractedExif {
  return {
    takenAt: null,
    takenAtSource: "upload_time",
    latitude: null,
    longitude: null,
    raw: {},
  };
}
