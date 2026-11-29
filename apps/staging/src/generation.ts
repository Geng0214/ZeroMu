import type { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { agnesReady, downloadResult, queryVideo, submitJob } from "./agnes";
import { createGenerationScreening } from "./generationScreening";
import type { ScreeningDecision } from "./generationScreening";
import { activeJobStates, bindNodeAsset, canvasAsset, generationEstimate, linkedText, nodeMediaKind } from "./pilotCanvas";
import type { CanvasDocument, GenerationQuota, JobReview, JobState, JobView, ProjectView } from "./pilotCanvas";

const identifier = z.string().min(1).max(200);
export const generationRequest = z.object({
  kind: z.enum(["image", "video"]), nodeId: identifier.optional(),
  afterJobId: z.uuid().optional(), sourceAssetId: z.uuid().optional(),
  prompt: z.string().trim().min(1).max(1800).optional(),
});
export const reviewRequest = z.discriminatedUnion("action", [
  z.object({ action: z.literal("retryResult") }),
  z.object({ action: z.literal("resumeVideo"), providerId: z.string().regex(/^[a-z0-9_-]{1,200}$/i), note: z.string().trim().min(3).max(500) }),
  z.object({ action: z.literal("confirmRejected"), note: z.string().trim().min(3).max(500) }),
  z.object({ action: z.literal("recordBill"), amount: z.number().int().min(0).max(100_000), note: z.string().trim().min(3).max(500) }),
]);
type GenerationInput = z.infer<typeof generationRequest>;
type ReviewInput = z.infer<typeof reviewRequest>;
type JobRow = JobView & {
  project: string; providerId: string | null; sourceAssetId: string | null; frameToken: string | null;
  estimate: number; updated: number; nextRun: number; retries: number; pollUntil: number | null;
};
type Outcome = { id: string } | { status: number; message: string };

const retryInterval = 8_000;
const frameLifetime = 2 * 60 * 60_000;
const maxResultRetries = 8;
const jobFields = "id, kind, state, nodeId, prompt, message, assetId, estimate, created, providerRef, submitCount, chargeState";
const conf = z.coerce.number().int().positive().max(100_000_000);
const accountLimit = conf.parse(process.env.ZEROMU_ACCOUNT_MONTHLY_MILLI_USD ?? 1_000);
const siteLimit = conf.parse(process.env.ZEROMU_SITE_MONTHLY_MILLI_USD ?? 5_000);

function prepareTables(db: Database) {
  const columns = db.query<{ name: string }, []>("PRAGMA table_info(jobs)").all();
  if (columns.some(column => column.name === "nodeId")) return;
  // ACT: 上一版内联 UNIQUE(project, kind) 需要重建表。保留任务 ID、媒体和已保存的供应商地址。
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS providerImages (job TEXT PRIMARY KEY REFERENCES jobs(id), url TEXT NOT NULL);
        CREATE TABLE jobsNext (
          id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id), kind TEXT NOT NULL, state TEXT NOT NULL,
          prompt TEXT NOT NULL, message TEXT, assetId TEXT REFERENCES assets(id), providerId TEXT, created INTEGER NOT NULL,
          nodeId TEXT, predecessor TEXT NOT NULL DEFAULT '', sourceAssetId TEXT REFERENCES assets(id),
          frameToken TEXT UNIQUE, frameExpires INTEGER, providerRef TEXT, estimate INTEGER NOT NULL DEFAULT 0,
          chargeState TEXT NOT NULL DEFAULT 'legacy', confirmedAmount INTEGER, submitCount INTEGER NOT NULL DEFAULT 0,
          updated INTEGER NOT NULL, nextRun INTEGER NOT NULL, retries INTEGER NOT NULL DEFAULT 0, pollUntil INTEGER
        );
        INSERT INTO jobsNext (id,project,kind,state,prompt,message,assetId,providerId,created,updated,nextRun)
          SELECT id,project,kind,state,prompt,message,assetId,providerId,created,created,created FROM jobs;
        DROP TABLE jobs;
        ALTER TABLE jobsNext RENAME TO jobs;
        ALTER TABLE providerImages RENAME TO jobResults;
        CREATE UNIQUE INDEX legacyJobPerKind ON jobs(project, kind) WHERE nodeId IS NULL;
        CREATE UNIQUE INDEX intentPerNode ON jobs(project, nodeId, predecessor) WHERE nodeId IS NOT NULL;
        CREATE INDEX jobsBySchedule ON jobs(state, nextRun);
        CREATE INDEX jobsByDate ON jobs(created);
        CREATE TABLE jobReviews (
          job TEXT NOT NULL REFERENCES jobs(id), reviewer TEXT NOT NULL REFERENCES accounts(id), action TEXT NOT NULL,
          note TEXT NOT NULL, amount INTEGER, recorded INTEGER NOT NULL
        );
      `);
      if (db.query("PRAGMA foreign_key_check").get()) throw new Error("任务迁移检查失败");
    })();
  } finally { db.exec("PRAGMA foreign_keys = ON"); }
}

export function createGeneration(db: Database, origin: URL, paused: () => boolean) {
  prepareTables(db);
  const screening = createGenerationScreening(db);
  const jobById = db.query<JobRow, [string]>("SELECT * FROM jobs WHERE id = ?");
  const resultUrl = db.query<{ url: string }, [string]>("SELECT url FROM jobResults WHERE job = ?");
  const frameMime = "assets.mime LIKE 'image/%'";
  const replaceResult = db.query("INSERT INTO jobResults VALUES (?, ?) ON CONFLICT(job) DO UPDATE SET url = excluded.url");
  db.query(`UPDATE jobs SET state = 'unknown', message = '提交时服务重启，请核对原任务与账单', updated = ?
    WHERE state = 'submitting'`).run(Date.now());

  function quota(account: string): GenerationQuota {
    const now = new Date();
    const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
    const amounts = db.query<{ accountUsed: number; siteUsed: number }, [string, number]>(`
      SELECT COALESCE(SUM(CASE WHEN projects.ownerId = ? THEN COALESCE(confirmedAmount, estimate) ELSE 0 END), 0) AS accountUsed,
        COALESCE(SUM(COALESCE(confirmedAmount, estimate)), 0) AS siteUsed
      FROM jobs JOIN projects ON projects.id = jobs.project
      WHERE chargeState IN ('held', 'estimated', 'confirmed') AND (jobs.created >= ? OR chargeState = 'held')
    `).get(account, monthStart)!;
    return { ...amounts, accountLimit, siteLimit, remaining: Math.max(0, Math.min(accountLimit - amounts.accountUsed, siteLimit - amounts.siteUsed)) };
  }

  function move(job: JobRow, state: JobState, message: string | null, nextRun = Date.now()) {
    db.query("UPDATE jobs SET state = ?, message = ?, updated = ?, nextRun = ? WHERE id = ?")
      .run(state, message, Date.now(), nextRun, job.id);
  }

  function released(job: JobRow, state: "rejected" | "cancelled", message: string, providerRef?: string | null) {
    db.query(`UPDATE jobs SET state = ?, message = ?, chargeState = 'released', confirmedAmount = 0,
      providerRef = COALESCE(?, providerRef), updated = ? WHERE id = ?`)
      .run(state, message, providerRef ?? null, Date.now(), job.id);
  }

  function saveAddress(job: JobRow, url: string, providerRef?: string | null) {
    db.transaction(() => {
      replaceResult.run(job.id, url);
      db.query("UPDATE jobs SET providerRef = COALESCE(?, providerRef), retries = 0 WHERE id = ?").run(providerRef ?? null, job.id);
      move(job, "saving", null, Date.now() + 4_000);
    })();
  }

  function list(project: string) {
    return db.query<JobView, [string]>(`SELECT ${jobFields} FROM jobs WHERE project = ? ORDER BY rowid`).all(project);
  }

  const enqueue = db.transaction((account: string, project: ProjectView, input: GenerationInput): Outcome => {
    const { kind, nodeId, afterJobId } = input;
    const predecessor = afterJobId ?? "";
    if ((nodeId && input.prompt !== undefined) || (!nodeId && (afterJobId || input.sourceAssetId))) {
      return { status: 400, message: "生成任务参数无效" };
    }
    const existing = nodeId
      ? db.query<{ id: string }, [string, string, string]>("SELECT id FROM jobs WHERE project = ? AND nodeId = ? AND predecessor = ?").get(project.id, nodeId, predecessor)
      : db.query<{ id: string }, [string, string]>("SELECT id FROM jobs WHERE project = ? AND nodeId IS NULL AND kind = ?").get(project.id, kind);
    if (existing) return { id: existing.id };
    if (paused()) return { status: 503, message: "站主已暂时关闭新生成任务" };
    const latest = nodeId ? db.query<JobRow, [string, string]>("SELECT * FROM jobs WHERE project = ? AND nodeId = ? ORDER BY rowid DESC LIMIT 1").get(project.id, nodeId) : null;
    if ((latest?.id ?? "") !== predecessor) return { status: 409, message: "此节点任务已更新，请重新打开画布" };
    if (latest && (activeJobStates.includes(latest.state) || latest.state === "unknown" || latest.chargeState === "held")) {
      return { status: 409, message: "请先等待或核对该节点的上一笔任务" };
    }
    const node = nodeId ? project.canvas.nodes.find(item => item.id === nodeId) : undefined;
    if (nodeId && (!node || nodeMediaKind(node.type) !== kind)) return { status: 400, message: "请选择同一画布中对应类型的节点" };
    const prompt = node ? linkedText(project.canvas, node) : input.prompt;
    if (!prompt || prompt.length > 1800) return { status: 400, message: "请输入或连接 1–1800 字的提示词" };
    let source: string | null = null;
    if (kind === "video") {
      const linked = project.canvas.edges.filter(edge => edge.target === nodeId).map(edge => project.canvas.nodes.find(item => item.id === edge.source));
      source = input.sourceAssetId ?? linked.map(item => item && canvasAsset(item, project.assets)).find(asset => asset?.mime.startsWith("image/"))?.id ??
        (!node ? project.jobs.find(job => job.kind === "image" && job.state === "complete")?.assetId : null) ?? null;
      if (!project.assets.some(asset => asset.id === source && asset.mime.startsWith("image/"))) return { status: 409, message: "请先连接或选择当前画布中的首帧图片" };
      if (db.query(`SELECT 1 FROM jobs JOIN projects ON projects.id = jobs.project
        WHERE projects.ownerId = ? AND kind = 'video' AND (state IN ('queued','submitting','running','saving','unknown') OR chargeState = 'held')`).get(account)) {
        return { status: 409, message: "这个账号已有一笔视频任务在处理或待核对" };
      }
    } else if (input.sourceAssetId) return { status: 400, message: "此生图任务仅接收文本提示词" };
    if (!agnesReady) return { status: 503, message: "服务器尚未配置 Agnes API 密钥" };
    const estimate = generationEstimate[kind];
    if (quota(account).remaining < estimate) return { status: 402, message: "可用生成额度不足，仍可继续编辑和查看作品" };
    const now = Date.now();
    const id = crypto.randomUUID();
    db.query(`INSERT INTO jobs (id,project,kind,state,prompt,created,nodeId,predecessor,sourceAssetId,estimate,chargeState,updated,nextRun)
      VALUES (?,?,?,'queued',?,?,?,?,?,?,'held',?,?)`).run(id, project.id, kind, prompt, now, nodeId ?? null, predecessor, source, estimate, now, now);
    if (screening.enabled) {
      screening.queue(id);
      db.query("UPDATE jobs SET message = ? WHERE id = ?").run("等待人工审核生成请求", id);
    }
    return { id };
  });

  function cancel(project: string, id: string): Outcome {
    const job = jobById.get(id);
    if (!job || job.project !== project) return { status: 404, message: "找不到任务" };
    if (job.state === "cancelled") return { id };
    if (job.state !== "queued") return { status: 409, message: "任务已开始提交，请等待原任务结果" };
    released(job, "cancelled", "提交前已取消");
    return { id };
  }

  function frame(token: string) {
    if (!/^[a-f0-9]{64}$/.test(token)) return;
    return db.query<{ mime: string; bytes: Uint8Array }, [string, number]>(`
      SELECT assets.mime, assets.bytes FROM jobs JOIN assets ON assets.id = jobs.sourceAssetId AND assets.project = jobs.project
      JOIN projects ON projects.id = jobs.project AND projects.deletedAt IS NULL
      WHERE jobs.frameToken = ? AND jobs.frameExpires > ? AND ${frameMime}
        AND jobs.state IN ('submitting','running','saving','unknown')
    `).get(token, Date.now());
  }

  function reviews(): JobReview[] {
    return db.query<Omit<JobReview, "canResume"> & { canResume: number }, []>(`
      SELECT ${jobFields.split(", ").map(field => "jobs." + field).join(", ")}, projects.name AS projectName,
        accounts.username, jobs.providerId,
        projects.deletedAt IS NULL AND EXISTS(SELECT 1 FROM jobResults WHERE job = jobs.id) AS canResume
      FROM jobs JOIN projects ON projects.id = jobs.project JOIN accounts ON accounts.id = projects.ownerId
      WHERE jobs.state = 'unknown' OR (jobs.state IN ('complete','failed','cancelled') AND jobs.chargeState IN ('held','estimated'))
      ORDER BY (jobs.state = 'unknown') DESC, jobs.updated DESC LIMIT 100
    `).all().map(job => ({ ...job, canResume: Boolean(job.canResume) }));
  }

  const review = db.transaction((id: string, reviewer: string, input: ReviewInput): Outcome => {
    const job = jobById.get(id);
    if (!job) return { status: 404, message: "找不到任务" };
    if ((input.action === "retryResult" || input.action === "resumeVideo") &&
      db.query("SELECT 1 FROM projects WHERE id = ? AND deletedAt IS NOT NULL").get(job.project)) {
      return { status: 409, message: "请先将画布从回收站恢复，再取回生成结果" };
    }
    if (input.action === "retryResult") {
      if (job.state !== "unknown" || !resultUrl.get(id)) return { status: 409, message: "当前没有可重取的结果地址" };
      db.query("UPDATE jobs SET retries = 0 WHERE id = ?").run(id);
      move(job, "saving", "重新取回原任务结果");
    } else if (input.action === "resumeVideo") {
      if (job.state !== "unknown" || job.kind !== "video") return { status: 409, message: "仅待核对的视频任务可恢复查询" };
      db.query("UPDATE jobs SET providerId = ?, retries = 0, pollUntil = ? WHERE id = ?").run(input.providerId, Date.now() + frameLifetime, id);
      move(job, "running", "继续查询已确认的原任务");
    } else if (input.action === "confirmRejected") {
      // 试用任务的账单也可能为零。只有另行确认未接单，才释放重提限制。
      if (job.state !== "unknown" || job.providerId || resultUrl.get(id) || job.chargeState === "confirmed") {
        return { status: 409, message: "当前任务已有接单或扣费记录，无法标为未接单" };
      }
      released(job, "rejected", "站主已根据供应商任务记录确认未接单");
    } else {
      if (activeJobStates.includes(job.state) || job.chargeState === "confirmed" || job.chargeState === "released") {
        return { status: 409, message: "该任务正在处理或已经核对" };
      }
      db.query("UPDATE jobs SET confirmedAmount = ?, chargeState = ?, updated = ? WHERE id = ?")
        .run(input.amount, input.amount === 0 ? "released" : "confirmed", Date.now(), id);
    }
    db.query("INSERT INTO jobReviews VALUES (?, ?, ?, ?, ?, ?)").run(id, reviewer, input.action,
      "note" in input ? input.note : "", input.action === "recordBill" ? input.amount : null, Date.now());
    return { id };
  });

  async function submit(job: JobRow) {
    const previous = !job.sourceAssetId && job.kind === "video" ? db.query<{ url: string }, [string]>(`
      SELECT jobResults.url FROM jobs JOIN jobResults ON jobResults.job = jobs.id
      WHERE jobs.project = ? AND jobs.kind = 'image' AND jobs.state = 'complete' ORDER BY jobs.rowid DESC LIMIT 1
    `).get(job.project) : null;
    if (job.kind === "video" && !job.sourceAssetId && !previous) {
      released(job, "rejected", "找不到已保存的首帧图片");
      return;
    }
    const token = job.sourceAssetId ? randomBytes(32).toString("hex") : null;
    const claim = db.query(`UPDATE jobs SET state = 'submitting', updated = ?, submitCount = submitCount + 1,
      frameToken = ?, frameExpires = ? WHERE id = ? AND state = 'queued'
      AND NOT EXISTS (SELECT 1 FROM generationScreening WHERE job = jobs.id AND stage <> 'running')`)
      .run(Date.now(), token, token ? Date.now() + frameLifetime : null, job.id);
    if (!claim.changes) return;
    try {
      const result = await submitJob(job.kind, job.prompt, token ? new URL(`/api/frames/${token}`, origin).href : previous?.url);
      if (result.outcome === "rejected") released(job, "rejected", result.message, result.ref);
      else if (result.outcome === "unknown") {
        db.query("UPDATE jobs SET providerRef = ? WHERE id = ?").run(result.ref, job.id);
        move(job, "unknown", result.message + "，请核对原任务与账单");
      } else if (result.url) saveAddress(job, result.url, result.ref);
      else if (result.id) {
        db.query("UPDATE jobs SET providerId = ?, providerRef = ?, pollUntil = ? WHERE id = ?")
          .run(result.id, result.ref, Date.now() + frameLifetime, job.id);
        move(job, "running", null, Date.now() + retryInterval);
      }
    } catch {
      move(job, "unknown", "未确认 Agnes 是否接单，请核对原任务与账单");
    }
  }

  function publishResult(job: JobRow, mime: string, bytes: Uint8Array) {
    const project = db.query<{ canvas: string }, [string]>("SELECT canvas FROM projects WHERE id = ?").get(job.project)!;
    const canvas = JSON.parse(project.canvas) as CanvasDocument;
    const asset = { id: crypto.randomUUID(), path: `generated/${job.id}.${mime.split("/")[1]}`, mime };
    db.query("INSERT INTO assets VALUES (?, ?, ?, ?, ?)").run(asset.id, job.project, asset.path, asset.mime, bytes);
    const node = canvas.nodes.find(item => item.id === job.nodeId);
    if (node && nodeMediaKind(node.type) === job.kind) {
      node.data = bindNodeAsset(node, job.kind, asset);
      db.query("UPDATE projects SET canvas = ?, revision = revision + 1 WHERE id = ?").run(JSON.stringify(canvas), job.project);
    }
    db.query(`UPDATE jobs SET state = 'complete', message = ?, assetId = ?, updated = ?,
      chargeState = CASE WHEN chargeState = 'held' THEN 'estimated' ELSE chargeState END WHERE id = ?`)
      .run(job.nodeId && !node ? "目标节点已删除，结果已保存在画布素材中" : null, asset.id, Date.now(), job.id);
  }

  const decideScreening = db.transaction((id: string, reviewer: string, decision: ScreeningDecision): Outcome => {
    const job = jobById.get(id);
    if (!job || !db.query("SELECT 1 FROM projects WHERE id = ? AND deletedAt IS NULL").get(job.project)) {
      return { status: 404, message: "找不到待审核的任务" };
    }
    const { stage, approved } = decision;
    if (screening.stage(id) !== stage || job.state !== (stage === "input" ? "queued" : "saving")) {
      return { status: 409, message: "任务已处理或状态已变化" };
    }
    if (stage === "input") {
      if (approved) {
        screening.approveInput(id);
        move(job, "queued", null);
      } else released(job, "rejected", "生成请求未通过人工审核");
    } else if (approved) {
      const result = screening.asset(id);
      if (!result) throw new Error("待审核的结果缺失");
      publishResult(job, result.mime, result.bytes);
    } else {
      db.query("DELETE FROM jobResults WHERE job = ?").run(id);
      move(job, "failed", "生成结果未通过人工审核");
    }
    db.query("INSERT INTO jobReviews VALUES (?, ?, ?, ?, NULL, ?)")
      .run(id, reviewer, `screening/${stage}/${approved ? "approved" : "rejected"}`, "", Date.now());
    return { id };
  });

  async function takeResult(job: JobRow) {
    const source = resultUrl.get(job.id);
    if (!source) {
      move(job, "unknown", "没有可取回的结果地址，请核对原任务");
      return;
    }
    try {
      const { bytes, mime } = await downloadResult(source.url, job.kind);
      db.transaction(() => {
        const stage = screening.stage(job.id);
        if (!stage) {
          publishResult(job, mime, bytes);
        } else {
          if (stage !== "running" || !screening.saveResult(job.id, mime, bytes)) throw new Error("生成审核状态已变化");
          db.query(`UPDATE jobs SET message = ?, updated = ?,
            chargeState = CASE WHEN chargeState = 'held' THEN 'estimated' ELSE chargeState END WHERE id = ?`)
            .run("已生成并等待人工审核，审核通过后可查看", Date.now(), job.id);
        }
      })();
    } catch {
      const retries = job.retries + 1;
      db.query("UPDATE jobs SET retries = ? WHERE id = ?").run(retries, job.id);
      if (retries >= maxResultRetries) move(job, "unknown", "多次取回原结果失败，请核对或手动重取");
      else move(job, "saving", "结果取回失败，稍后重取同一结果", Date.now() + retryInterval * retries);
    }
  }

  async function advance(job: JobRow) {
    if (job.state === "queued") return submit(job);
    if (job.state === "saving") return takeResult(job);
    if (job.kind === "image") {
      move(job, "saving", null);
      return;
    }
    if (!job.providerId || Date.now() > (job.pollUntil ?? job.created + frameLifetime)) {
      move(job, "unknown", "无法确认原视频任务，请核对任务编号和账单");
      return;
    }
    try {
      const result = await queryVideo(job.providerId);
      if (result.terminal) move(job, result.terminal, "Agnes 已结束任务，等待核对实际账单");
      else if (result.url) saveAddress(job, result.url);
      else if (result.missingUrl) move(job, "unknown", "Agnes 已完成任务但未返回结果地址");
      else move(job, "running", null, Date.now() + retryInterval);
    } catch {
      db.query("UPDATE jobs SET retries = retries + 1 WHERE id = ?").run(job.id);
      move(job, "running", "暂时无法查询，将继续检查原任务", Date.now() + retryInterval);
    }
  }

  // ACT: 预发布单进程逐笔处理，提交状态先持久化；进程中断后不会再次发起已尝试的 POST。
  let working = false;
  const worker = setInterval(async () => {
    if (working || !agnesReady) return;
    working = true;
    try {
      const job = db.query<JobRow, [number]>(`SELECT jobs.* FROM jobs JOIN projects ON projects.id = jobs.project
        WHERE jobs.state IN ('queued','running','saving') AND projects.deletedAt IS NULL
          AND NOT EXISTS (SELECT 1 FROM generationScreening WHERE job = jobs.id AND stage <> 'running')
          AND nextRun <= ? ORDER BY nextRun, jobs.rowid LIMIT 1`).get(Date.now());
      if (job) await advance(job);
    } catch { console.error("预发布任务处理失败"); }
    finally { working = false; }
  }, 2_000);
  worker.unref();
  return { list, quota, enqueue, cancel, frame, reviews, review, screening, decideScreening };
}
