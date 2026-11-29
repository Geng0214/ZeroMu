import { Database } from "bun:sqlite";
import express from "express";
import type { ErrorRequestHandler, Request, Response } from "express";
import { dirname, resolve } from "node:path";
import { mkdir, stat } from "@toonflow/file";
import { z } from "zod";
import { canvasSchema, maxUploadBytes, mediaType, nodeMediaKind, normalNodeData, normalizeAssetPath, position } from "./pilotCanvas";
import type { CanvasDocument, CanvasAsset, ProjectView } from "./pilotCanvas";
import { agnesReady } from "./agnes";
import { createAccounts } from "./accounts";
import { createGeneration, generationRequest, reviewRequest } from "./generation";
import { screeningDecision } from "./generationScreening";
import { shareSelection } from "./shareSnapshot";
import { createShares } from "./shares";
import { createShareModeration, shareReportInput, shareReviewInput } from "./shareModeration";
import { createOperations } from "./operations";
import { createPilotMetrics } from "./pilotMetrics";
import { initializeProjectLifecycle } from "../ops/projectData";
import { createProjectLifecycle } from "./projectLifecycle";
import { carriesGeneratedPngLabel } from "./pngLabels";

const port = Number(process.env.PORT ?? 5181);
const origin = new URL(process.env.ZEROMU_STAGING_ORIGIN ?? process.env.RENDER_EXTERNAL_URL ?? `http://127.0.0.1:${port}`);
const secure = origin.protocol === "https:";
const dataPath = process.env.ZEROMU_STAGING_DB;
if (!dataPath) throw new Error("请设置持久的 ZEROMU_STAGING_DB 路径");
if (!secure && !["127.0.0.1", "localhost"].includes(origin.hostname)) throw new Error("远程预发布必须使用 HTTPS");
if (process.env.RENDER && !dataPath.startsWith("/var/data/")) throw new Error("Render 数据库必须位于 /var/data 持久盘内");
if (process.env.RENDER && !(await stat("/var/data")).isDirectory()) throw new Error("Render 持久盘未挂载");

const root = resolve(import.meta.dir, "../dist");
await stat(resolve(root, "index.html"));
await mkdir(dirname(dataPath), { recursive: true });
const db = new Database(dataPath, { strict: true });
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA secure_delete = ON;
  CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, canvas TEXT NOT NULL, created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS assets (id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id), path TEXT NOT NULL, mime TEXT NOT NULL, bytes BLOB NOT NULL);
  CREATE TABLE IF NOT EXISTS assetDeclarations (asset TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE);
  CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id), kind TEXT NOT NULL, state TEXT NOT NULL, prompt TEXT NOT NULL,
    message TEXT, assetId TEXT REFERENCES assets(id), providerId TEXT, created INTEGER NOT NULL, UNIQUE(project, kind)
  );
`);

const accounts = await createAccounts(db, secure, process.env.ZEROMU_STAGING_PASSWORD);
initializeProjectLifecycle(db);
const operations = createOperations(db, dirname(dataPath));
const generation = createGeneration(db, origin, operations.paused);
const pilotMetrics = createPilotMetrics(db);
const shares = createShares(db);
const moderation = createShareModeration(db, shares);
const lifecycle = createProjectLifecycle(db, shares.revoke);
const app = express();
app.disable("x-powered-by");
app.set("trust proxy", "loopback");

type StoredProject = Pick<ProjectView, "id" | "name" | "revision"> & { canvas: string; ownerId: string };
const ownedProject = db.query<StoredProject, [string, string]>(
  "SELECT id, name, revision, canvas, ownerId FROM projects WHERE id = ? AND ownerId = ? AND deletedAt IS NULL",
);
const ownsActiveProject = db.query("SELECT 1 FROM projects WHERE id = ? AND ownerId = ? AND deletedAt IS NULL");
const projectAssets = db.query<Omit<CanvasAsset, "generated"> & { declared: number }, [string]>(`
  SELECT assets.id, path, mime, assetDeclarations.asset IS NOT NULL AS declared
  FROM assets LEFT JOIN assetDeclarations ON assetDeclarations.asset = assets.id WHERE project = ? ORDER BY assets.rowid
`);
const insertAsset = db.query("INSERT INTO assets VALUES (?, ?, ?, ?, ?)");
const declareAsset = db.query("INSERT INTO assetDeclarations VALUES (?)");

function saveAsset(id: string, project: string, path: string, mime: string, bytes: Uint8Array): CanvasAsset {
  const generated = mime === "image/png" && carriesGeneratedPngLabel(bytes);
  insertAsset.run(id, project, path, mime, bytes);
  if (generated) declareAsset.run(id);
  return { id, path, mime, generated };
}

function projectView(project: StoredProject): ProjectView {
  const { id, name, revision } = project;
  const { nodes, edges, viewport } = JSON.parse(project.canvas) as CanvasDocument;
  const jobs = generation.list(id);
  const generatedAssets = new Set(jobs.map(job => job.assetId));
  const assets = projectAssets.all(id).map(({ declared, ...asset }) => ({ ...asset, generated: Boolean(declared) || generatedAssets.has(asset.id) }));
  const byPath = new Map(assets.map(asset => [normalizeAssetPath(asset.path), asset]));
  for (const node of nodes) {
    if (node.type !== "remote-textNode") continue;
    const data = normalNodeData(node.data);
    if (typeof data.textSnapshot === "string" || typeof data.textPath !== "string" || !/\.(md|txt)$/i.test(data.textPath)) continue;
    const textAsset = byPath.get(normalizeAssetPath(data.textPath));
    if (!textAsset) continue;
    const text = db.query<{ bytes: Uint8Array }, [string]>("SELECT bytes FROM assets WHERE id = ? AND length(bytes) <= 131072").get(textAsset.id);
    if (text) node.data = { ...data, textSnapshot: new TextDecoder().decode(text.bytes) };
  }
  return {
    id, name, revision, canvas: { toonflowCanvas: true, nodes, edges, viewport },
    assets, jobs, quota: generation.quota(project.ownerId),
  };
}

app.use((req, res, next) => {
  if (req.method === "PUT" && /^\/api\/projects\/[^/]+\/?$/.test(req.path)) res.once("finish", () => operations.trackSave(res.statusCode));
  res.set({
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex, nofollow",
    "Content-Security-Policy": "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; style-src 'self' 'unsafe-inline'; form-action 'self'",
  });
  next();
});

app.get("/health", (_req, res) => {
  db.query("SELECT 1").get();
  res.json({ ok: true });
});

app.get("/api/frames/:token", (req, res) => {
  const image = generation.frame(req.params.token);
  if (!image) return res.sendStatus(404);
  res.set("Content-Type", image.mime).send(Buffer.from(image.bytes));
});

app.get("/share/:token", (req, res) => {
  res.status(shares.active(req.params.token) ? 200 : 404).sendFile(resolve(root, "index.html"));
});

app.get("/api/shares/:token", (req, res) => {
  const snapshot = shares.publicView(req.params.token);
  if (!snapshot) return res.status(404).json({ message: "此分享链接已撤回或不存在" });
  res.json(snapshot);
});

app.get("/api/shares/:token/assets/:id", (req, res) => {
  const asset = shares.publicAsset(req.params.token, req.params.id);
  if (!asset) return res.sendStatus(404);
  sendAsset(req, res, asset);
});

app.use("/api", (req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD" && req.get("origin") !== origin.origin) {
    return res.status(403).json({ message: "请从预发布网站重新打开页面" });
  }
  next();
});

app.post("/api/shares/:token/reports", express.json({ limit: "1kb", inflate: false }), (req, res) => {
  const input = shareReportInput.safeParse(req.body);
  if (!input.success) return res.status(400).json({ message: "请选择举报原因" });
  const status = moderation.report(req.params.token, input.data);
  if (status === 404) return res.status(404).json({ message: "此分享链接已撤回或不存在" });
  if (status === 409) return res.status(409).json({ message: "公开版本已更新，请查看新版后再举报" });
  res.json({ ok: true });
});

app.use("/api", accounts);

app.get("/api/shareReports", (_req, res) => {
  if (res.locals.accountId !== "owner") return res.sendStatus(404);
  res.json(moderation.list());
});

app.post("/api/shareReports/:id", express.json({ limit: "1kb", inflate: false }), (req, res) => {
  if (res.locals.accountId !== "owner") return res.sendStatus(404);
  const input = shareReviewInput.safeParse(req.body);
  if (!input.success) return res.status(400).json({ message: "请选择处理方式" });
  const status = moderation.review(req.params.id, input.data.action);
  if (status === 404) return res.sendStatus(404);
  if (status === 409) return res.status(409).json({ message: "举报已处理或原分享版本已变更，请重新核对" });
  res.json(moderation.list());
});

app.post("/api/shareReports/restrictions/:project", (req, res) => {
  if (res.locals.accountId !== "owner" || !moderation.release(req.params.project)) return res.sendStatus(404);
  res.json(moderation.list());
});

app.get("/api/projects", (_req, res) => {
  const projects = db.query("SELECT id, name FROM projects WHERE ownerId = ? AND deletedAt IS NULL ORDER BY created DESC").all(res.locals.accountId);
  res.json({ projects, agnesReady, generationPaused: operations.paused(), account: res.locals.account });
});

const projectName = z.string().trim().min(1).max(120);
app.post("/api/projects", express.json({ limit: "30mb", inflate: false }), (req, res) => {
  const parsed = z.object({ name: projectName, canvas: canvasSchema }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "画布无效。请用零幕画布库导出的 JSON 文件重试" });
  const { name, canvas: { bundledAssets, ...canvas } } = parsed.data;
  const id = crypto.randomUUID();
  const assets = (bundledAssets ?? []).map(asset => {
    const bytes = Buffer.from(asset.base64, "base64");
    return { path: normalizeAssetPath(asset.path), bytes, mime: mediaType(bytes) };
  });
  for (const node of canvas.nodes) {
    const data = normalNodeData(node.data);
    if (nodeMediaKind(node.type)) delete data.stagingAssetId;
  }
  if (assets.reduce((sum, asset) => sum + asset.bytes.length, 0) > 20 * 1024 * 1024) {
    return res.status(413).json({ message: "预发布每张画布最多导入 20 MB 媒体" });
  }
  const accountId = res.locals.accountId;
  const blocked = db.transaction(() => {
    const limit = lifecycle.createLimit(accountId);
    if (limit) return limit;
    db.query("INSERT INTO projects (id, name, canvas, created, ownerId) VALUES (?, ?, ?, ?, ?)").run(id, name, JSON.stringify(canvas), Date.now(), accountId);
    for (const asset of assets) {
      saveAsset(crypto.randomUUID(), id, asset.path, asset.mime ?? "application/octet-stream", asset.bytes);
    }
  })();
  if (blocked) return res.status(409).json({ message: blocked });
  res.status(201).json(projectView(ownedProject.get(id, accountId)!));
});

app.get("/api/projects/:id", (req, res) => {
  const project = ownedProject.get(req.params.id, res.locals.accountId);
  if (!project) return res.status(404).json({ message: "找不到画布" });
  res.json(projectView(project));
});

app.delete("/api/projects/:id", (req, res) => {
  const blocked = lifecycle.trash(req.params.id, res.locals.accountId);
  if (blocked === "missing") return res.sendStatus(404);
  if (blocked) return res.status(409).json({ message: blocked });
  res.json({ ok: true });
});

app.get("/api/projectTrash", (_req, res) => {
  res.json({ projects: lifecycle.trashList(res.locals.accountId) });
});

app.post("/api/projectTrash/:id/restore", (req, res) => {
  const blocked = lifecycle.restore(req.params.id, res.locals.accountId);
  if (blocked === "missing") return res.sendStatus(404);
  if (blocked) return res.status(409).json({ message: blocked });
  res.json({ ok: true });
});

app.delete("/api/projectTrash/:id", (req, res) => {
  const blocked = lifecycle.purge(req.params.id, res.locals.accountId);
  if (blocked === "missing") return res.sendStatus(404);
  if (blocked) return res.status(409).json({ message: blocked });
  res.json({ ok: true });
});

app.get("/api/projects/:id/share", (req, res) => {
  const project = ownedProject.get(req.params.id, res.locals.accountId);
  if (!project) return res.status(404).json({ message: "找不到画布" });
  res.json({ share: shares.byProject(project.id), blocked: moderation.blocked(project.id) });
});

app.put("/api/projects/:id/share", express.json({ limit: "150kb", inflate: false }), (req, res) => {
  const project = ownedProject.get(req.params.id, res.locals.accountId);
  if (!project) return res.status(404).json({ message: "找不到画布" });
  if (moderation.blocked(project.id)) return res.status(409).json({ message: "此画布的公开分享已下架，请联系站主复核" });
  const selected = shareSelection.safeParse(req.body);
  if (!selected.success) return res.status(400).json({ message: "请设置标题并选择要公开的节点" });
  if (project.revision !== selected.data.revision) return res.status(409).json({ message: "画布已更新，请重新打开并预览后发布" });
  const share = shares.publish(projectView(project), selected.data);
  if (!share) return res.status(400).json({ message: "选中的节点已变更，请重新选择" });
  res.json({ share });
});

app.delete("/api/projects/:id/share", (req, res) => {
  const project = ownedProject.get(req.params.id, res.locals.accountId);
  if (!project) return res.status(404).json({ message: "找不到画布" });
  shares.revoke(project.id);
  res.json({ share: null });
});

const projectRevision = z.object({
  name: projectName,
  revision: z.number().int().nonnegative(),
});
const projectUpdate = z.union([projectRevision.extend({
  canvas: canvasSchema.refine(value => !value.bundledAssets?.length),
}), projectRevision.extend({
  positions: z.array(z.object({ id: z.string().min(1).max(200), position })).max(500),
})]);
app.put("/api/projects/:id", (req, res, next) => {
  const account = res.locals.accountId;
  if (account !== "owner" && ownsActiveProject.get(req.params.id, account)) {
    res.once("finish", () => pilotMetrics.trackSave(res.statusCode));
  }
  next();
}, express.json({ limit: "30mb", inflate: false }), (req, res) => {
  const project = ownedProject.get(req.params.id, res.locals.accountId);
  if (!project) return res.status(404).json({ message: "找不到画布" });
  const input = projectUpdate.safeParse(req.body);
  if (!input.success) return res.status(400).json({ message: "画布保存数据无效" });
  const { name, revision } = input.data;
  if (revision !== project.revision) return res.status(409).json({ message: "画布已在别处更新。请保留当前修改并重新打开画布" });
  const canvas = JSON.parse(project.canvas) as CanvasDocument;
  if ("canvas" in input.data) {
    const updated = input.data.canvas;
    const media = new Map(projectAssets.all(project.id).map(asset => [asset.id, asset.mime]));
    for (const node of updated.nodes) {
      const kind = nodeMediaKind(node.type);
      const id = normalNodeData(node.data).stagingAssetId;
      if (kind && id !== undefined && (typeof id !== "string" || !media.get(id)?.startsWith(`${kind}/`))) {
        return res.status(400).json({ message: "节点素材必须属于当前画布且类型匹配" });
      }
    }
    Object.assign(canvas, { nodes: updated.nodes, edges: updated.edges, viewport: updated.viewport });
  } else {
    const { positions } = input.data;
    const positionsById = new Map(positions.map(item => [item.id, item.position]));
    if (positionsById.size !== positions.length || canvas.nodes.length !== positions.length ||
      canvas.nodes.some(node => !positionsById.has(node.id))) {
      return res.status(400).json({ message: "节点与已保存的画布不一致" });
    }
    for (const node of canvas.nodes) node.position = positionsById.get(node.id)!;
  }
  const saved = db.query("UPDATE projects SET name = ?, canvas = ?, revision = revision + 1 WHERE id = ? AND ownerId = ? AND revision = ?")
    .run(name, JSON.stringify(canvas), project.id, res.locals.accountId, revision);
  if (!saved.changes) return res.status(409).json({ message: "画布已在别处更新。请保留当前修改并重新打开画布" });
  res.json(projectView(ownedProject.get(project.id, res.locals.accountId)!));
});

const uploadName = z.string().trim().min(1).max(180).regex(/^[^/\\\x00-\x1f]+$/);
app.post("/api/projects/:id/assets", (req, res, next) => {
  if (!ownedProject.get(req.params.id, res.locals.accountId)) return res.sendStatus(404);
  next();
}, express.raw({ type: "application/octet-stream", limit: maxUploadBytes, inflate: false }), (req, res) => {
  const projectId = req.params.id;
  if (!ownedProject.get(projectId, res.locals.accountId)) return res.sendStatus(404);
  const name = uploadName.safeParse(req.query.name);
  if (!name.success || !Buffer.isBuffer(req.body) || !req.body.length) {
    return res.status(400).json({ message: "请选择一份有效的图片或视频文件" });
  }
  const mime = mediaType(req.body);
  if (!mime) return res.status(415).json({ message: "支持 PNG、JPEG、WebP、MP4 和 WebM" });
  const kind = req.query.kind;
  if ((kind !== "image" && kind !== "video") || !mime.startsWith(`${kind}/`)) {
    return res.status(415).json({ message: "文件类型与选中的节点不匹配" });
  }
  const asset = db.transaction(() => {
    const usage = db.query<{ bytes: number; count: number }, [string]>("SELECT COALESCE(SUM(length(bytes)), 0) AS bytes, COUNT(*) AS count FROM assets WHERE project = ?").get(projectId)!;
    if (usage.count >= 200 || usage.bytes + req.body.length > 100 * 1024 * 1024) return;
    const id = crypto.randomUUID();
    return saveAsset(id, projectId, `uploads/${id}/${name.data}`, mime, req.body);
  })();
  if (!asset) return res.status(409).json({ message: "画布素材已达到 100 MB 或 200 份的上限" });
  res.status(201).json(asset);
});

function sendAsset(req: Request, res: Response, asset: { mime: string; bytes: Uint8Array }) {
  const { length } = asset.bytes;
  const ranges = req.range(length);
  res.set({ "Content-Type": asset.mime, "Accept-Ranges": "bytes" });
  if (ranges === -1) return res.status(416).set("Content-Range", `bytes */${length}`).end();
  if (Array.isArray(ranges) && ranges.type === "bytes" && ranges.length === 1) {
    const { start, end } = ranges[0];
    return res.status(206).set("Content-Range", `bytes ${start}-${end}/${length}`).send(Buffer.from(asset.bytes.subarray(start, end + 1)));
  }
  res.send(Buffer.from(asset.bytes));
}

app.get("/api/assets/:id", (req, res) => {
  const asset = db.query<{ mime: string; bytes: Uint8Array }, [string, string]>(`
    SELECT assets.mime, assets.bytes FROM assets JOIN projects ON assets.project = projects.id
    WHERE assets.id = ? AND projects.ownerId = ? AND projects.deletedAt IS NULL
  `).get(req.params.id, res.locals.accountId);
  if (!asset || asset.mime === "application/octet-stream") return res.sendStatus(404);
  sendAsset(req, res, asset);
});

app.post("/api/projects/:id/jobs", express.json({ limit: "8kb" }), (req, res) => {
  const project = ownedProject.get(req.params.id, res.locals.accountId);
  if (!project) return res.status(404).json({ message: "找不到画布" });
  const input = generationRequest.safeParse(req.body);
  if (!input.success) return res.status(400).json({ message: "生成任务参数无效" });
  const result = generation.enqueue(res.locals.accountId, projectView(project), input.data);
  if ("status" in result) return res.status(result.status).json({ message: result.message });
  res.status(202).json({ ...projectView(project), requestedJobId: result.id });
});

app.post("/api/projects/:id/jobs/:jobId/cancel", (req, res) => {
  const project = ownedProject.get(req.params.id, res.locals.accountId);
  if (!project) return res.status(404).json({ message: "找不到画布" });
  const result = generation.cancel(project.id, req.params.jobId);
  if ("status" in result) return res.status(result.status).json({ message: result.message });
  res.json(projectView(project));
});

app.get("/api/generationReview", (_req, res) => {
  if (!res.locals.account.canInvite) return res.sendStatus(404);
  res.json({ jobs: generation.reviews(), quota: generation.quota(res.locals.accountId) });
});

app.get("/api/generationScreening", (_req, res) => {
  if (res.locals.accountId !== "owner") return res.sendStatus(404);
  res.json(generation.screening.list());
});

app.get("/api/generationScreening/:id/asset", (req, res) => {
  if (res.locals.accountId !== "owner") return res.sendStatus(404);
  const asset = generation.screening.asset(req.params.id);
  if (!asset) return res.sendStatus(404);
  sendAsset(req, res, asset);
});

app.post("/api/generationScreening/:id", express.json({ limit: "1kb", inflate: false }), (req, res) => {
  if (res.locals.accountId !== "owner") return res.sendStatus(404);
  const input = screeningDecision.safeParse(req.body);
  if (!input.success) return res.status(400).json({ message: "审核决定无效" });
  const result = generation.decideScreening(req.params.id, res.locals.accountId, input.data);
  if ("status" in result) return res.status(result.status).json({ message: result.message });
  res.json(generation.screening.list());
});

app.post("/api/generationReview/:id", express.json({ limit: "3kb" }), (req, res) => {
  if (!res.locals.account.canInvite) return res.sendStatus(404);
  const input = reviewRequest.safeParse(req.body);
  if (!input.success) return res.status(400).json({ message: "请填写有效的核对记录" });
  const result = generation.review(req.params.id, res.locals.accountId, input.data);
  if ("status" in result) return res.status(result.status).json({ message: result.message });
  res.json({ jobs: generation.reviews(), quota: generation.quota(res.locals.accountId) });
});

app.get("/api/operations", async (_req, res) => {
  if (!res.locals.account.canInvite) return res.sendStatus(404);
  res.json({ ...await operations.summary(), pilot: pilotMetrics.summary() });
});

app.put("/api/operations/generation", express.json({ limit: "1kb" }), async (req, res) => {
  if (!res.locals.account.canInvite) return res.sendStatus(404);
  const input = z.object({ paused: z.boolean() }).safeParse(req.body);
  if (!input.success) return res.status(400).json({ message: "请选择启用或暂停新生成" });
  operations.setPaused(input.data.paused);
  res.json({ ...await operations.summary(), pilot: pilotMetrics.summary() });
});
app.use("/api", (_req, res) => res.sendStatus(404));
app.use(express.static(root));
const handleError: ErrorRequestHandler = (cause, _req, res, _next) => {
  if (res.headersSent) return _next(cause);
  if (cause?.status === 413) res.status(413).json({ message: "文件或画布超过体积限制" });
  else if (cause?.status === 400) res.status(400).json({ message: "请求格式无效" });
  else {
    console.error("预发布请求处理失败");
    res.status(500).json({ message: "预发布服务暂时无法完成操作" });
  }
};
app.use(handleError);
app.listen(port, process.env.RENDER && secure ? "0.0.0.0" : "127.0.0.1", () => console.log(`零幕预发布已监听 ${port}`));
