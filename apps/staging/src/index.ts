import { Database } from "bun:sqlite";
import express from "express";
import type { ErrorRequestHandler, Request } from "express";
import { createHash, randomBytes } from "node:crypto";
import { dirname, resolve } from "node:path";
import { mkdir, stat } from "@toonflow/file";
import { z } from "zod";
import { canvasSchema, mediaType } from "./pilotCanvas";
import type { CanvasDocument, JobKind, JobView, ProjectView } from "./pilotCanvas";
import { agnesReady, downloadResult, queryVideo, submitJob } from "./agnes";

const port = Number(process.env.PORT ?? 5181);
const origin = new URL(process.env.ZEROMU_STAGING_ORIGIN ?? process.env.RENDER_EXTERNAL_URL ?? `http://127.0.0.1:${port}`);
const secure = origin.protocol === "https:";
const passphrase = process.env.ZEROMU_STAGING_PASSWORD;
const dataPath = process.env.ZEROMU_STAGING_DB;
if (!passphrase || passphrase.length < 20 || !dataPath) throw new Error("请设置至少 20 字符的 ZEROMU_STAGING_PASSWORD 与持久的 ZEROMU_STAGING_DB 路径");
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

const passwordHash = await Bun.password.hash(passphrase);
const cookieName = secure ? "__Host-zeroMuPilot" : "zeroMuPilot";
const cookieOptions = { secure, httpOnly: true, sameSite: "strict" as const, path: "/" };
const sessionAge = 8 * 60 * 60 * 1000;
const app = express();
app.disable("x-powered-by");

function sessionId(req: Request) {
  const raw = req.get("cookie")?.split(";").map(value => value.trim()).find(value => value.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
  return raw && /^[a-f0-9]{64}$/.test(raw) ? createHash("sha256").update(passphrase!).update(raw).digest("hex") : "";
}

function projectView(id: string): ProjectView | undefined {
  const project = db.query<{ id: string; name: string; canvas: string }, [string]>("SELECT id, name, canvas FROM projects WHERE id = ?").get(id);
  if (!project) return;
  const { nodes, edges, viewport } = JSON.parse(project.canvas) as CanvasDocument;
  return {
    id, name: project.name, canvas: { nodes, edges, viewport },
    assets: db.query<ProjectView["assets"][number], [string]>("SELECT id, path, mime FROM assets WHERE project = ? ORDER BY rowid").all(id),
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

let loginWindow = 0;
let loginAttempts = 0;
app.post("/api/login", express.json({ limit: "2kb" }), async (req, res) => {
  const now = Date.now();
  if (now >= loginWindow) {
    loginWindow = now + 60_000;
    loginAttempts = 0;
  }
  if (loginAttempts >= 10) return res.status(429).json({ message: "尝试次数过多，请稍后登录" });
  loginAttempts++;
  const value = z.string().min(1).max(512).safeParse(req.body?.password);
  if (!value.success || !await Bun.password.verify(value.data, passwordHash)) return res.status(401).json({ message: "验收口令无效" });
  const token = randomBytes(32).toString("hex");
  const id = createHash("sha256").update(passphrase).update(token).digest("hex");
  db.query("DELETE FROM sessions WHERE expires <= ?").run(now);
  db.query("INSERT INTO sessions VALUES (?, ?)").run(id, now + sessionAge);
  res.cookie(cookieName, token, { ...cookieOptions, maxAge: sessionAge }).json({ ok: true });
});

app.use("/api", (req, res, next) => {
  if (!db.query("SELECT 1 FROM sessions WHERE id = ? AND expires > ?").get(sessionId(req), Date.now())) {
    return res.status(401).json({ message: "请登录预发布工作台" });
  }
  next();
});

app.post("/api/logout", (req, res) => {
  db.query("DELETE FROM sessions WHERE id = ?").run(sessionId(req));
  res.clearCookie(cookieName, cookieOptions).json({ ok: true });
});
app.get("/api/projects", (_req, res) => {
  res.json({ projects: db.query("SELECT id, name FROM projects ORDER BY created DESC").all(), agnesReady });
});

app.post("/api/projects", express.json({ limit: "30mb", inflate: false }), (req, res) => {
  const parsed = z.object({ name: z.string().trim().min(1).max(120), canvas: canvasSchema }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "画布无效。请用零幕画布库导出的 JSON 文件重试" });
  const { name, canvas: { bundledAssets, ...canvas } } = parsed.data;
  const id = crypto.randomUUID();
  const assets = bundledAssets.map(asset => {
    const bytes = Buffer.from(asset.base64, "base64");
    return { path: asset.path.replaceAll("\\", "/"), bytes, mime: mediaType(bytes) };
  });
  if (assets.reduce((sum, asset) => sum + asset.bytes.length, 0) > 20 * 1024 * 1024) {
    return res.status(413).json({ message: "预发布每张画布最多导入 20 MB 媒体" });
  }
  const imported = db.transaction(() => {
    const count = db.query<{ count: number }, []>("SELECT COUNT(*) AS count FROM projects").get()!.count;
    if (count >= 5) return false;
    db.query("INSERT INTO projects VALUES (?, ?, ?, ?)").run(id, name, JSON.stringify(canvas), Date.now());
    for (const asset of assets) {
      db.query("INSERT INTO assets VALUES (?, ?, ?, ?, ?)").run(crypto.randomUUID(), id, asset.path, asset.mime ?? "application/octet-stream", asset.bytes);
    }
    return true;
  })();
  if (!imported) return res.status(409).json({ message: "当前预发布工作台已达到 5 张画布上限" });
  res.status(201).json(projectView(id));
});

app.get("/api/projects/:id", (req, res) => {
  const project = projectView(req.params.id);
  if (!project) return res.status(404).json({ message: "找不到画布" });
  res.json(project);
});

app.get("/api/assets/:id", (req, res) => {
  const asset = db.query<{ mime: string; bytes: Uint8Array }, [string]>("SELECT mime, bytes FROM assets WHERE id = ?").get(req.params.id);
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
  const input = z.object({ kind: z.enum(["image", "video"]), prompt: z.string().trim().min(1).max(1800) }).safeParse(req.body);
  if (!input.success) return res.status(400).json({ message: "请输入 1–1800 字的提示词" });
  if (!agnesReady) return res.status(503).json({ message: "服务器尚未配置 Agnes API 密钥" });
  const id = req.params.id;
  if (!db.query("SELECT 1 FROM projects WHERE id = ?").get(id)) return res.status(404).json({ message: "找不到画布" });
  const { kind, prompt } = input.data;
  if (kind === "video" && !db.query("SELECT 1 FROM jobs WHERE project = ? AND kind = 'image' AND state = 'complete'").get(id)) {
    return res.status(409).json({ message: "请先生成首帧图片" });
  }
  // ACT: 每张验收画布只接受一笔生图和一笔视频。重复请求读取已记录的任务，避免试用阶段重复付费。
  db.query("INSERT INTO jobs (id,project,kind,state,prompt,created) VALUES (?,?,?,'queued',?,?) ON CONFLICT(project,kind) DO NOTHING")
    .run(crypto.randomUUID(), id, kind, prompt, Date.now());
  res.status(202).json(projectView(id));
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
  if (cause?.status === 413) res.status(413).json({ message: "导入文件超过体积限制" });
  else if (cause?.status === 400) res.status(400).json({ message: "请求格式无效" });
  else {
    console.error("预发布请求处理失败");
    res.status(500).json({ message: "预发布服务暂时无法完成操作" });
  }
};
app.use(handleError);
app.listen(port, process.env.RENDER && secure ? "0.0.0.0" : "127.0.0.1", () => console.log(`零幕预发布已监听 ${port}`));
