import { Database } from "bun:sqlite";
import express from "express";
import type { ErrorRequestHandler } from "express";
import { dirname, resolve } from "node:path";
import { mkdir, stat } from "@toonflow/file";
import { z } from "zod";
import { canvasSchema, maxUploadBytes, mediaType, nodeMediaKind, normalNodeData, normalizeAssetPath, position } from "./pilotCanvas";
import type { CanvasDocument, JobKind, JobView, ProjectView } from "./pilotCanvas";
import { agnesReady, downloadResult, queryVideo, submitJob } from "./agnes";
import { createAccounts } from "./accounts";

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
  CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, canvas TEXT NOT NULL, created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS assets (id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id), path TEXT NOT NULL, mime TEXT NOT NULL, bytes BLOB NOT NULL);
  CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id), kind TEXT NOT NULL, state TEXT NOT NULL, prompt TEXT NOT NULL,
    message TEXT, assetId TEXT REFERENCES assets(id), providerId TEXT, created INTEGER NOT NULL, UNIQUE(project, kind)
  );
  CREATE TABLE IF NOT EXISTS providerImages (job TEXT PRIMARY KEY REFERENCES jobs(id), url TEXT NOT NULL);
`);

const accounts = await createAccounts(db, secure, process.env.ZEROMU_STAGING_PASSWORD);
const app = express();
app.disable("x-powered-by");
app.set("trust proxy", "loopback");

type StoredProject = Pick<ProjectView, "id" | "name" | "revision"> & { canvas: string };
const ownedProject = db.query<StoredProject, [string, string]>("SELECT id, name, revision, canvas FROM projects WHERE id = ? AND ownerId = ?");
const projectAssets = db.query<ProjectView["assets"][number], [string]>("SELECT id, path, mime FROM assets WHERE project = ? ORDER BY rowid");

function projectView(project: StoredProject): ProjectView {
  const { id, name, revision } = project;
  const { nodes, edges, viewport } = JSON.parse(project.canvas) as CanvasDocument;
  const assets = projectAssets.all(id);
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
    assets,
    jobs: db.query<JobView, [string]>("SELECT id, kind, state, prompt, message, assetId FROM jobs WHERE project = ? ORDER BY rowid").all(id),
  };
}

app.use((_req, res, next) => {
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

app.use("/api", (req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD" && req.get("origin") !== origin.origin) {
    return res.status(403).json({ message: "请从预发布网站重新打开页面" });
  }
  next();
});

app.use("/api", accounts);

app.get("/api/projects", (_req, res) => {
  const projects = db.query("SELECT id, name FROM projects WHERE ownerId = ? ORDER BY created DESC").all(res.locals.accountId);
  res.json({ projects, agnesReady, account: res.locals.account });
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
  const imported = db.transaction(() => {
    const count = db.query<{ count: number }, [string]>("SELECT COUNT(*) AS count FROM projects WHERE ownerId = ?").get(accountId)!.count;
    if (count >= 5) return false;
    db.query("INSERT INTO projects (id, name, canvas, created, ownerId) VALUES (?, ?, ?, ?, ?)").run(id, name, JSON.stringify(canvas), Date.now(), accountId);
    for (const asset of assets) {
      db.query("INSERT INTO assets VALUES (?, ?, ?, ?, ?)").run(crypto.randomUUID(), id, asset.path, asset.mime ?? "application/octet-stream", asset.bytes);
    }
    return true;
  })();
  if (!imported) return res.status(409).json({ message: "当前预发布工作台已达到 5 张画布上限" });
  res.status(201).json(projectView(ownedProject.get(id, accountId)!));
});

app.get("/api/projects/:id", (req, res) => {
  const project = ownedProject.get(req.params.id, res.locals.accountId);
  if (!project) return res.status(404).json({ message: "找不到画布" });
  res.json(projectView(project));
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
app.put("/api/projects/:id", express.json({ limit: "30mb", inflate: false }), (req, res) => {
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
    const path = `uploads/${id}/${name.data}`;
    db.query("INSERT INTO assets VALUES (?, ?, ?, ?, ?)").run(id, projectId, path, mime, req.body);
    return { id, path, mime };
  })();
  if (!asset) return res.status(409).json({ message: "画布素材已达到 100 MB 或 200 份的上限" });
  res.status(201).json(asset);
});

app.get("/api/assets/:id", (req, res) => {
  const asset = db.query<{ mime: string; bytes: Uint8Array }, [string, string]>(`
    SELECT assets.mime, assets.bytes FROM assets JOIN projects ON assets.project = projects.id
    WHERE assets.id = ? AND projects.ownerId = ?
  `).get(req.params.id, res.locals.accountId);
  if (!asset || asset.mime === "application/octet-stream") return res.sendStatus(404);
  const { length } = asset.bytes;
  const ranges = req.range(length);
  res.set({ "Content-Type": asset.mime, "Accept-Ranges": "bytes" });
  if (ranges === -1) return res.status(416).set("Content-Range", `bytes */${length}`).end();
  if (Array.isArray(ranges) && ranges.type === "bytes" && ranges.length === 1) {
    const { start, end } = ranges[0];
    return res.status(206).set("Content-Range", `bytes ${start}-${end}/${length}`).send(Buffer.from(asset.bytes.subarray(start, end + 1)));
  }
  res.send(Buffer.from(asset.bytes));
});

app.post("/api/projects/:id/jobs", express.json({ limit: "8kb" }), (req, res) => {
  const id = req.params.id;
  const project = ownedProject.get(id, res.locals.accountId);
  if (!project) return res.status(404).json({ message: "找不到画布" });
  const input = z.object({ kind: z.enum(["image", "video"]), prompt: z.string().trim().min(1).max(1800) }).safeParse(req.body);
  if (!input.success) return res.status(400).json({ message: "请输入 1–1800 字的提示词" });
  if (!agnesReady) return res.status(503).json({ message: "服务器尚未配置 Agnes API 密钥" });
  const { kind, prompt } = input.data;
  if (kind === "video" && !db.query("SELECT 1 FROM jobs WHERE project = ? AND kind = 'image' AND state = 'complete'").get(id)) {
    return res.status(409).json({ message: "请先生成首帧图片" });
  }
  // ACT: 每张验收画布只接受一笔生图和一笔视频。重复请求读取已记录的任务，避免试用阶段重复付费。
  db.query("INSERT INTO jobs (id,project,kind,state,prompt,created) VALUES (?,?,?,'queued',?,?) ON CONFLICT(project,kind) DO NOTHING")
    .run(crypto.randomUUID(), id, kind, prompt, Date.now());
  res.status(202).json(projectView(project));
});

type WorkerJob = JobView & { project: string; providerId: string | null; created: number };
const setState = db.query("UPDATE jobs SET state = ?, message = ? WHERE id = ?");
db.query("UPDATE jobs SET state = 'unknown', message = '服务在提交时重启，请先核对账单和任务记录' WHERE state = 'submitting'").run();

async function advance(job: WorkerJob) {
  if (job.state === "queued") {
    const reference = job.kind === "video" ? db.query<{ url: string }, [string]>(`
      SELECT providerImages.url FROM jobs JOIN providerImages ON providerImages.job = jobs.id
      WHERE jobs.project = ? AND jobs.kind = 'image' AND jobs.state = 'complete'`).get(job.project) : undefined;
    if (job.kind === "video" && !reference) {
      setState.run("failed", "找不到已保存的首帧图片", job.id);
      return;
    }
    setState.run("submitting", null, job.id);
    try {
      const result = await submitJob(job.kind, job.prompt, reference?.url);
      if (result.id) db.query("UPDATE jobs SET state = 'running', providerId = ? WHERE id = ?").run(result.id, job.id);
      else if (result.url) {
        const url = result.url;
        db.transaction(() => {
          db.query("INSERT INTO providerImages (job, url) VALUES (?, ?)").run(job.id, url);
          setState.run("running", null, job.id);
        })();
      } else setState.run("failed", result.message ?? "Agnes 拒绝任务", job.id);
    } catch {
      setState.run("unknown", "未能确认 Agnes 是否接单，请先核对账单和任务记录", job.id);
    }
    return;
  }
  if ((job.kind === "video" && !job.providerId) || Date.now() - job.created > 2 * 60 * 60 * 1000) {
    setState.run("unknown", "超过预发布查询时限，请按原任务核对", job.id);
    return;
  }
  try {
    const result: { url?: string; message?: string } = job.kind === "image"
      ? { url: db.query<{ url: string }, [string]>("SELECT url FROM providerImages WHERE job = ?").get(job.id)?.url }
      : await queryVideo(job.providerId!);
    if (result.message) setState.run("failed", result.message, job.id);
    if (!result.url) return;
    const { bytes, mime } = await downloadResult(result.url, job.kind);
    db.transaction(() => {
      const assetId = crypto.randomUUID();
      const suffix = mime.split("/")[1];
      db.query("INSERT INTO assets VALUES (?, ?, ?, ?, ?)").run(assetId, job.project, `${job.kind === "image" ? "生成图片" : "生成视频"}.${suffix}`, mime, bytes);
      db.query("UPDATE jobs SET state = 'complete', message = NULL, assetId = ? WHERE id = ?").run(assetId, job.id);
    })();
  } catch {
    setState.run("running", "查询或取回媒体暂时失败，服务会继续检查原任务", job.id);
  }
}

let working = false;
async function work() {
  if (working || !agnesReady) return;
  working = true;
  try {
    const jobs = db.query<WorkerJob, []>("SELECT * FROM jobs WHERE state IN ('queued', 'running') ORDER BY created").all();
    for (const job of jobs) await advance(job);
  } finally {
    working = false;
  }
}
setInterval(() => void work().catch(() => console.error("预发布任务处理失败")), 8_000).unref();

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
