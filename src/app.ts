import express, { Request, Response } from "express";
import path from "node:path";
import { User } from "@prisma/client";
import { approveCount, createCount, db, HttpError } from "./counts";

export const app = express();
app.use(express.json());
const publicDir = path.resolve(process.cwd(), "public");
app.use(express.static(publicDir));
app.get("/", (_req, res) => res.sendFile(path.join(publicDir, "index.html")));

type Handler = (user: User, req: Request, res: Response) => Promise<unknown>;

// DEVELOPMENT ONLY: trusts the x-user-id header. Replace with your team's login middleware.
const route = (handler: Handler) => async (req: Request, res: Response) => {
  try {
    const user = await db.user.findUnique({ where: { id: req.header("x-user-id") ?? "" } });
    if (!user) throw new HttpError(401, "Sign in first");
    await handler(user, req, res);
  } catch (e: any) {
    if (e instanceof HttpError) return void res.status(e.status).json({ error: e.message });
    if (e?.code === "P2034") return void res.status(409).json({ error: "Changed by someone else; try again" });
    console.error(e);
    res.status(500).json({ error: "Server error" });
  }
};

app.get("/api/v1/health", (_req, res) => void res.json({ ok: true }));

app.post("/api/v1/counts", route(async (user, req, res) => {
  const c = await createCount(user, req.body);
  // Blind count: the system figure is never sent to the person counting.
  res.status(201).json({ id: c.id, status: c.status, countedQuantity: c.countedQty });
}));

app.post("/api/v1/counts/:id/approve", route(async (user, req, res) => {
  const c = await approveCount(user, req.params.id, req.body);
  res.json({ id: c.id, status: c.status });
}));
