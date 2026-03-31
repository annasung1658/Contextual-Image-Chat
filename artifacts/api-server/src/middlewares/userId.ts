import type { Request, Response, NextFunction } from "express";

export function requireUserId(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const rawUserId = req.headers["x-user-id"];
  const userId = Array.isArray(rawUserId) ? rawUserId[0] : rawUserId;

  if (!userId) {
    res.status(400).json({ error: "Missing x-user-id header" });
    return;
  }

  // Attach to request for downstream handlers
  (req as unknown as Record<string, unknown>).userId = userId;
  next();
}
