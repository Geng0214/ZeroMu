import type { Database } from "bun:sqlite";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { json, Router } from "express";
import type { Request } from "express";
import { z } from "zod";
import { agnesReady, downloadResult, queryVideo, requestAgentTurn, submitJob } from "./agnes";
import { generationEstimate, maxUploadBytes, mediaType } from "./pilotCanvas";
import type { JobKind, JobState } from "./pilotCanvas";

const day = 86_400_000;
const jobLifetime = 2 * 60 * 60_000;
const retryInterval = 8_000;
const limit = z.coerce.number().int().positive().max(100_000_000);
const networkLimit = limit.parse(process.env.ZEROMU_ACCOUNT_MONTHLY_MILLI_USD ?? 1_000);
const siteLimit = limit.parse(process.env.ZEROMU_SITE_MONTHLY_MILLI_USD ?? 5_000);
const paused = process.env.ZEROMU_GENERATION_PAUSED === "1";
const idSchema = z.uuid();
const secretSchema = z.string().regex(/^[a-f0-9]{64}$/);
const inputSchema = z.object({
  id: idSchema,
  created: z.number().int(),
  kind: z.enum(["image", "video"]),
  prompt: z.string().trim().min(1).max(1800),
  frame: z.base64().max(Math.ceil(maxUploadBytes / 3) * 4).optional(),
});
type Job = {
  id: string; kind: JobKind; state: JobState; prompt: string | null; message: string | null;
  frameToken: string | null; providerId: string | null; resultUrl: string | null; created: number; retries: number;
};

export function guestGeneration(db: Database, origin: URL) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS guestSecret (id INTEGER PRIMARY KEY, secret TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS guestJobs (
      id TEXT PRIMARY KEY, secret TEXT NOT NULL, network TEXT NOT NULL, kind TEXT NOT NULL,
      state TEXT NOT NULL, prompt TEXT, message TEXT, frameToken TEXT UNIQUE, frameMime TEXT, frame BLOB,
      providerId TEXT, resultUrl TEXT, resultMime TEXT, result BLOB,
      created INTEGER NOT NULL, updated INTEGER NOT NULL, nextRun INTEGER NOT NULL, retries INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS guestSchedule ON guestJobs(state, nextRun);
    CREATE INDEX IF NOT EXISTS guestNetwork ON guestJobs(network, state);
    CREATE TABLE IF NOT EXISTS guestCharges (id TEXT PRIMARY KEY, network TEXT NOT NULL, created INTEGER NOT NULL, amount INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS guestChargeDate ON guestCharges(created);
  `);
  db.query("INSERT OR IGNORE INTO guestSecret VALUES (1, ?)").run(randomBytes(32).toString("hex"));
  const networkSecret = db.query<{ secret: string }, []>("SELECT secret FROM guestSecret WHERE id = 1").get()!.secret;
  const networkOf = (request: Request) => createHmac("sha256", networkSecret).update(request.ip ?? "local").digest("hex");
  const presentedSecret = (request: Request) => {
    const value = secretSchema.safeParse(request.get("authorization")?.slice(7));
    if (request.get("authorization")?.startsWith("Bearer ") && value.success) return createHash("sha256").update(value.data).digest("hex");
  };
  const statusByKey = db.query<{ id: string; state: JobState; message: string | null }, [string, string]>(
    "SELECT id, state, message FROM guestJobs WHERE id = ? AND secret = ?",
  );
  const loadStatus = (request: Request) => {
    const secret = presentedSecret(request);
    const id = idSchema.safeParse(request.params.id);
    return secret && id.success ? statusByKey.get(id.data, secret) : null;
  };
  const quota = (network: string) => {
    const date = new Date();
    const month = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
    const { siteUsed, accountUsed } = db.query<{ siteUsed: number; accountUsed: number }, [string, number]>(`
      SELECT COALESCE(SUM(amount), 0) AS siteUsed,
        COALESCE(SUM(CASE WHEN network = ? THEN amount ELSE 0 END), 0) AS accountUsed
      FROM guestCharges WHERE created >= ?
    `).get(network, month)!;
    return { accountUsed, accountLimit: networkLimit, siteUsed, siteLimit,
      remaining: Math.max(0, Math.min(siteLimit - siteUsed, networkLimit - accountUsed)) };
  };
  const info = (network: string) => ({ agnesReady, paused, quota: quota(network) });
  const finish = db.query(`
    UPDATE guestJobs SET state = ?, message = ?, prompt = NULL, frameToken = NULL, frameMime = NULL, frame = NULL,
      providerId = NULL, resultUrl = NULL, resultMime = ?, result = ?, updated = ? WHERE id = ?
  `);
  const mark = db.query("UPDATE guestJobs SET state = ?, message = ?, nextRun = ?, updated = ? WHERE id = ?");
  const release = db.query("DELETE FROM guestCharges WHERE id = ?");
  db.query(`
    UPDATE guestJobs SET state = 'unknown', message = '提交时服务已重启，原请求可能已接单',
      prompt = NULL, frameToken = NULL, frameMime = NULL, frame = NULL, updated = ? WHERE state = 'submitting'
  `).run(Date.now());

  const expire = db.transaction(() => {
    const now = Date.now();
    db.query("DELETE FROM guestCharges WHERE id IN (SELECT id FROM guestJobs WHERE state = 'queued' AND created <= ?)").run(now - jobLifetime);
    db.query(`
      UPDATE guestJobs SET state = CASE state WHEN 'queued' THEN 'cancelled' WHEN 'complete' THEN 'failed' ELSE 'unknown' END,
        message = '任务或结果已过期',
        prompt = NULL, frameToken = NULL, frameMime = NULL, frame = NULL, providerId = NULL, resultUrl = NULL,
        resultMime = NULL, result = NULL, updated = ?
      WHERE (state IN ('queued','running','saving') AND created <= ?) OR (state = 'complete' AND result IS NOT NULL AND updated <= ?)
    `).run(now, now - jobLifetime, now - day);
    db.query("DELETE FROM guestJobs WHERE created < ? AND state NOT IN ('submitting','running','saving')").run(now - 2 * day);
    db.query("DELETE FROM guestCharges WHERE created < ?").run(now - 62 * day);
  });

  const enqueue = db.transaction((input: z.infer<typeof inputSchema>, secret: string, network: string, frame: Buffer | null, mime: string | null) => {
    const existing = db.query("SELECT 1 FROM guestJobs WHERE id = ?").get(input.id);
    if (existing) return statusByKey.get(input.id, secret) ? 202 : 404;
    const now = Date.now();
    if (input.created < now - day || input.created > now + 5 * 60_000) return 410;
    if (!agnesReady || paused) return 503;
    if (quota(network).remaining < generationEstimate[input.kind]) return 402;
    const counts = db.query<{ allCount: number; networkCount: number }, [string]>(`
      SELECT COUNT(*) AS allCount, COALESCE(SUM(network = ?), 0) AS networkCount FROM guestJobs
      WHERE state IN ('queued','submitting','running','saving')
    `).get(network)!;
    if (counts.allCount >= 12 || counts.networkCount >= 2) return 429;
    db.query(`
      INSERT INTO guestJobs (id,secret,network,kind,state,prompt,frameToken,frameMime,frame,created,updated,nextRun)
      VALUES (?,?,?,?,'queued',?,?,?,?,?,?,?)
    `).run(input.id, secret, network, input.kind, input.prompt, frame ? randomBytes(32).toString("hex") : null, mime, frame, now, now, now);
    db.query("INSERT INTO guestCharges VALUES (?,?,?,?)").run(input.id, network, now, generationEstimate[input.kind]);
    return 202;
  });

  const router = Router();
  let attemptWindow = 0;
  const attempts = new Map<string, number>();
  router.get("/generation", (req, res) => { res.json(info(networkOf(req))); });
  const text = z.string().max(8000);
  const toolName = z.string().regex(/^[a-zA-Z\d_]{1,64}$/);
  const agentInput = z.object({
    messages: z.array(z.union([
      z.object({ role: z.enum(["user", "system"]), content: text }),
      z.object({ role: z.literal("assistant"), content: text, tool_calls: z.array(z.object({
        id: z.string().max(128), type: z.literal("function"),
        function: z.object({ name: toolName, arguments: z.string().max(3500) }),
      })).max(4).optional() }),
      z.object({ role: z.literal("tool"), content: text, tool_call_id: z.string().max(128) }),
    ])).min(1).max(18),
    tools: z.array(z.object({ type: z.literal("function"), function: z.object({
      name: toolName, description: z.string().max(500), parameters: z.record(z.string(), z.json()),
    }) })).max(10),
  });
  let agentCalls = 0;
  router.post("/browserAgent/turn", json({ limit: "40kb", inflate: false }), async (req, res) => {
    const parsed = agentInput.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Agent 请求无效或上下文超过限制" });
    if (!agnesReady || paused) return res.status(503).json({ message: "Agnes 文本服务暂不可用" });
    const network = networkOf(req);
    if (agentCalls >= 3) return res.status(429).json({ message: "Agent 正忙，请稍后再试" });
    const estimate = 10;
    if (quota(network).remaining < estimate) return res.status(402).json({ message: "本网络或站点的生成额度不足" });
    db.query("INSERT INTO guestCharges VALUES (?,?,?,?)").run(crypto.randomUUID(), network, Date.now(), estimate);
    agentCalls++;
    try { return res.json(await requestAgentTurn(parsed.data.messages, parsed.data.tools)); }
    catch { return res.status(502).json({ message: "Agnes 暂时无法回答，请稍后再试" }); }
    finally { agentCalls--; }
  });
  router.post("/generation/jobs", (req, res, next) => {
    const secret = presentedSecret(req);
    if (!secret) return res.status(400).json({ message: "生成请求无效" });
    const now = Date.now();
    if (now >= attemptWindow) {
      attempts.clear();
      attemptWindow = now + 60_000;
    }
    const network = networkOf(req);
    const count = attempts.get(network) ?? 0;
    if (count >= 18 || (!count && attempts.size >= 4096)) return res.status(429).json({ message: "请求过多，请稍后再试" });
    attempts.set(network, count + 1);
    next();
  }, json({ limit: "33mb", inflate: false }), (req, res) => {
    const secret = presentedSecret(req)!;
    const parsed = inputSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "生成请求无效" });
    const input = parsed.data;
    const network = networkOf(req);
    const existing = statusByKey.get(input.id, secret);
    if (existing) return res.status(202).json({ ...existing, ...info(network) });
    const frame = input.frame ? Buffer.from(input.frame, "base64") : null;
    const mime = frame && mediaType(frame) || null;
    if (input.kind === "image" ? input.frame !== undefined : !frame || frame.length > maxUploadBytes || !mime?.startsWith("image/")) {
      return res.status(400).json({ message: "视频需要有效的 PNG、JPEG 或 WebP 首帧图片，最多 24 MB" });
    }
    const status = enqueue(input, secret, network, frame, mime);
    if (status === 202) return res.status(status).json({ ...statusByKey.get(input.id, secret), ...info(network) });
    const messages: Record<number, string> = {
      402: "本网络或站点的生成额度不足", 404: "找不到任务", 410: "生成请求已过期，请检查设备时间",
      429: "生成队列已满，请稍后再试", 503: "Agnes 生成暂不可用",
    };
    return res.status(status).json({ message: messages[status], ...info(network) });
  });
  router.get("/generation/jobs/:id", (req, res) => {
    const job = loadStatus(req);
    if (!job) return res.sendStatus(404);
    return res.json({ ...job, ...info(networkOf(req)) });
  });
  router.get("/generation/jobs/:id/result", (req, res) => {
    const job = loadStatus(req);
    if (!job) return res.sendStatus(404);
    const row = db.query<{ resultMime: string; result: Uint8Array }, [string, number]>(
      "SELECT resultMime, result FROM guestJobs WHERE id = ? AND result IS NOT NULL AND updated > ?",
    ).get(job.id, Date.now() - day);
    if (!row) return res.sendStatus(410);
    return res.type(row.resultMime).send(Buffer.from(row.result));
  });
  router.post("/generation/jobs/:id/received", (req, res) => {
    const job = loadStatus(req);
    if (!job) return res.sendStatus(404);
    if (job.state !== "complete") return res.sendStatus(409);
    db.query("UPDATE guestJobs SET result = NULL, resultMime = NULL WHERE id = ? AND result IS NOT NULL").run(job.id);
    return res.sendStatus(204);
  });
  router.post("/generation/jobs/:id/cancel", (req, res) => {
    const job = loadStatus(req);
    if (!job) return res.sendStatus(404);
    if (job.state === "cancelled") return res.sendStatus(204);
    if (job.state !== "queued") return res.status(409).json({ message: "任务已开始提交，请等待原任务结果" });
    db.transaction(() => {
      finish.run("cancelled", "提交前已取消", null, null, Date.now(), job.id);
      release.run(job.id);
    })();
    return res.sendStatus(204);
  });
  router.get("/frames/:token", (req, res) => {
    const token = secretSchema.safeParse(req.params.token);
    const frame = token.success && db.query<{ mime: string; frame: Uint8Array }, [string, number]>(`
      SELECT frameMime AS mime, frame FROM guestJobs WHERE frameToken = ? AND created > ?
        AND state IN ('submitting','running','saving')
    `).get(token.data, Date.now() - jobLifetime);
    if (!frame) return res.sendStatus(404);
    return res.type(frame.mime).send(Buffer.from(frame.frame));
  });

  const finishJob = (job: Job, state: JobState, message: string | null, mime: string | null = null, bytes: Buffer | null = null) =>
    finish.run(state, message, mime, bytes, Date.now(), job.id);
  const next = (job: Job, state: JobState, message: string | null, delay: number) =>
    mark.run(state, message, Date.now() + delay, Date.now(), job.id);
  function saveAddress(job: Job, address: string) {
    db.query("UPDATE guestJobs SET resultUrl = ?, state = 'saving', retries = 0, nextRun = ?, updated = ? WHERE id = ?")
      .run(address, Date.now(), Date.now(), job.id);
  }

  async function advance(job: Job) {
    if (Date.now() >= job.created + jobLifetime) return expire();
    if (job.state === "queued") {
      db.query("UPDATE guestJobs SET state = 'submitting', prompt = NULL, updated = ? WHERE id = ?").run(Date.now(), job.id);
      try {
        const frameUrl = job.frameToken ? new URL(`/api/frames/${job.frameToken}`, origin).href : undefined;
        const result = await submitJob(job.kind, job.prompt!, frameUrl);
        if (result.outcome !== "accepted") {
          db.transaction(() => {
            finishJob(job, result.outcome, result.message);
            if (result.outcome === "rejected") release.run(job.id);
          })();
        } else if (result.url) saveAddress(job, result.url);
        else db.query("UPDATE guestJobs SET providerId = ?, state = 'running', nextRun = ?, updated = ? WHERE id = ?")
          .run(result.id!, Date.now() + retryInterval, Date.now(), job.id);
      } catch {
        finishJob(job, "unknown", "未确认 Agnes 是否接单，请核对原任务");
      }
      return;
    }
    if (job.state === "running") {
      try {
        const result = await queryVideo(job.providerId!);
        if (result.terminal) finishJob(job, result.terminal, "Agnes 已结束任务");
        else if (result.url) saveAddress(job, result.url);
        else if (result.missingUrl) finishJob(job, "unknown", "Agnes 已完成任务但未返回结果地址");
        else next(job, "running", null, retryInterval);
      } catch {
        next(job, "running", "暂时无法查询，将继续检查原任务", retryInterval);
      }
      return;
    }
    try {
      const { bytes, mime } = await downloadResult(job.resultUrl!, job.kind);
      finishJob(job, "complete", null, mime, bytes);
    } catch {
      const retries = job.retries + 1;
      if (retries >= 8) finishJob(job, "unknown", "多次取回原结果失败");
      else {
        db.query("UPDATE guestJobs SET retries = ? WHERE id = ?").run(retries, job.id);
        next(job, "saving", "结果取回失败，稍后重取同一结果", retryInterval * retries);
      }
    }
  }

  // ACT: 单进程串行提交。提交状态先落盘，重启后只恢复已取得供应商任务编号或结果地址的任务。
  expire();
  let working = false;
  let nextCleanup = Date.now() + 60_000;
  setInterval(async () => {
    if (working) return;
    working = true;
    try {
      if (Date.now() >= nextCleanup) {
        expire();
        nextCleanup = Date.now() + 60_000;
      }
      if (!agnesReady) return;
      const job = db.query<Job, [number, number]>(`
        SELECT id,kind,state,prompt,message,frameToken,providerId,resultUrl,created,retries FROM guestJobs
        WHERE (state IN ('running','saving') OR (state = 'queued' AND ? = 0)) AND nextRun <= ? ORDER BY nextRun LIMIT 1
      `).get(Number(paused), Date.now());
      if (job) await advance(job);
    } catch {
      console.error("预发布生成任务处理失败");
    } finally { working = false; }
  }, 2_000).unref();
  return router;
}
