import type { Request, Response, NextFunction } from "express";

const API_KEY = process.env["API_SECRET_KEY"] ?? "";

export function requireApiKey(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (!API_KEY) {
    res.status(500).json({ error: "Server misconfiguration: API key not set" });
    return;
  }

  const header = req.headers["x-api-key"];
  const key = Array.isArray(header) ? header[0] : header;

  if (!key || key !== API_KEY) {
    req.log.warn({ ip: req.ip }, "Unauthorized API key attempt");
    res.status(401).json({ error: "Unauthorized: invalid or missing API key" });
    return;
  }

  next();
}
