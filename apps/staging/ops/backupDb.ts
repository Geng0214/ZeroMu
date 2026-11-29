import { Database } from "bun:sqlite";
import { constants, copyFile, link, mkdir, mkdtemp, readdir, rm, stat, unlink } from "@toonflow/file";
import { dirname, join, resolve } from "node:path";
import { initializeProjectLifecycle, initializeShareModerationData, purgeProjectContent } from "./projectData";
import type { ProjectDeletion, ShareRestriction, StoredShareReport } from "./projectData";

const retentionMs = 30 * 24 * 60 * 60_000;
const snapshotPattern = /^stage-\d{8}T\d{6}Z-[a-f0-9]{8}\.sqlite$/;

function withDb<T>(path: string, readOnly: boolean, use: (db: Database) => T) {
  const db = new Database(path, { readonly: readOnly, create: false, strict: true });
  try { return use(db); }
  finally { db.close(); }
}

function check(db: Database) {
  const rows = db.query<{ integrity_check: string }, []>("PRAGMA integrity_check").all();
  if (rows.length !== 1 || rows[0]?.integrity_check !== "ok" || db.query("PRAGMA foreign_key_check").get()) {
    throw new Error("SQLite 完整性或外键检查失败");
  }
}

function hasTable(db: Database, name: string) {
  return Boolean(db.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name));
}

async function backup(source: string, directory: string) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const scratch = await mkdtemp(join(directory, ".stageBackup"));
  try {
    const candidate = join(scratch, "snapshot.sqlite");
    withDb(source, true, db => {
      db.exec("PRAGMA busy_timeout = 5000");
      db.query("VACUUM INTO ?").run(candidate);
    });
    withDb(candidate, true, check);
    const stamp = new Date().toISOString().slice(0, 19).replaceAll(/[-:]/g, "") + "Z";
    const target = join(directory, `stage-${stamp}-${crypto.randomUUID().slice(0, 8)}.sqlite`);
    await link(candidate, target);
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!entry.isFile() || !snapshotPattern.test(entry.name)) continue;
      const path = join(directory, entry.name);
      if (Date.now() - (await stat(path)).mtimeMs > retentionMs) await unlink(path);
    }
    return target;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function restore(source: string, target: string, currentPath?: string) {
  if (source === target || target === currentPath) throw new Error("恢复只允许写入新的隔离数据库文件");
  withDb(source, true, check);
  const latest = currentPath ? withDb(currentPath, true, db => db.transaction(() => {
    const knownShares = hasTable(db, "canvasShares")
      ? new Map(db.query<{ token: string; published: number }, []>("SELECT token, published FROM canvasShares").all()
        .map(row => [row.token, row.published]))
      : new Map<string, number>();
    const deletionColumns = new Set(db.query<{ name: string }, []>("PRAGMA table_info(projects)").all().map(column => column.name));
    const projects = deletionColumns.has("deletedAt") && deletionColumns.has("purgedAt")
      ? db.query<ProjectDeletion, []>("SELECT id, ownerId, deletedAt, purgedAt FROM projects").all() : [];
    const moderation = hasTable(db, "shareRestrictions") && hasTable(db, "shareReports")
      ? {
        restrictions: db.query<ShareRestriction, []>("SELECT project, blocked, changedAt FROM shareRestrictions").all(),
        reports: db.query<StoredShareReport, []>("SELECT * FROM shareReports").all(),
      } : undefined;
    const denials = hasTable(db, "generationScreening") ? db.query<{
      job: string; action: "screening/input/rejected" | "screening/output/rejected"; reviewer: string; recorded: number;
      chargeState: string; confirmedAmount: number | null;
    }, []>(`
      SELECT jobReviews.job, action, reviewer, recorded, jobs.chargeState, jobs.confirmedAmount
      FROM jobReviews JOIN jobs ON jobs.id = jobReviews.job
      WHERE action IN ('screening/input/rejected', 'screening/output/rejected')
    `).all() : [];
    return { knownShares, projects, moderation, denials };
  })()) : undefined;
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  await copyFile(source, target, constants.COPYFILE_EXCL);
  try {
    withDb(target, false, db => {
      db.exec("PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON");
      db.transaction(() => {
        if (hasTable(db, "sessions")) db.exec("DELETE FROM sessions");
        if (hasTable(db, "accountSessions")) db.exec("DELETE FROM accountSessions");
        if (hasTable(db, "invitations")) db.exec("DELETE FROM invitations WHERE usedBy IS NULL");
        if (hasTable(db, "jobs")) {
          // ACT: 旧快照可能落后于已发出的付费请求。恢复时，只有已持久化的原结果或任务编号可以继续读取。
          db.query("UPDATE jobs SET state = 'unknown', message = ? WHERE state IN ('queued', 'submitting')")
            .run("从备份恢复，请核对原任务再决定是否重提");
        }
        if (latest?.denials.length && hasTable(db, "generationScreening")) {
          const pending = db.query("SELECT 1 FROM generationScreening WHERE job = ?");
          for (const row of latest.denials) {
            if (!pending.get(row.job)) continue;
            const isInput = row.action === "screening/input/rejected";
            db.query(`UPDATE jobs SET state = ?, message = ?, chargeState = ?, confirmedAmount = ?,
              updated = ? WHERE id = ?`)
              .run(isInput ? "rejected" : "failed", isInput ? "生成请求未通过人工审核" : "生成结果未通过人工审核",
                row.chargeState, row.confirmedAmount, row.recorded, row.job);
            db.query("DELETE FROM jobResults WHERE job = ?").run(row.job);
            db.query("INSERT INTO jobReviews VALUES (?, ?, ?, '', NULL, ?)").run(row.job, row.reviewer, row.action, row.recorded);
          }
        }
        if (hasTable(db, "canvasShares")) {
          const active = db.query<{ token: string; project: string; published: number }, []>("SELECT token, project, published FROM canvasShares").all();
          for (const row of active) {
            if (latest?.knownShares.get(row.token) === row.published) continue;
            db.query("INSERT OR IGNORE INTO shareRevocations VALUES (?, ?)").run(row.token, Date.now());
            db.query("DELETE FROM sharedAssets WHERE project = ?").run(row.project);
            db.query("DELETE FROM canvasShares WHERE project = ?").run(row.project);
          }
        }
        if (latest?.projects.length) {
          initializeProjectLifecycle(db);
          const columns = new Set(db.query<{ name: string }, []>("PRAGMA table_info(projects)").all().map(column => column.name));
          const ownerColumn = columns.has("ownerId") ? "ownerId" : "'owner' AS ownerId";
          const backupProject = db.query<ProjectDeletion, [string]>(`SELECT id, ${ownerColumn}, deletedAt, purgedAt FROM projects WHERE id = ?`);
          for (const current of latest.projects) {
            const prior = backupProject.get(current.id);
            if (!prior || prior.ownerId !== current.ownerId || prior.purgedAt !== null) continue;
            if (current.purgedAt !== null && current.deletedAt !== null) {
              purgeProjectContent(db, current.id, current.deletedAt, current.purgedAt);
            } else if (prior.deletedAt !== current.deletedAt) {
              const revision = columns.has("revision") ? ", revision = revision + 1" : "";
              db.query(`UPDATE projects SET deletedAt = ?${revision} WHERE id = ?`).run(current.deletedAt, current.id);
            }
          }
        }
        if (latest?.moderation) {
          initializeProjectLifecycle(db);
          initializeShareModerationData(db);
          db.exec("DELETE FROM shareReports; DELETE FROM shareRestrictions");
          const restored = db.query("SELECT 1 FROM projects WHERE id = ? AND purgedAt IS NULL");
          const restriction = db.query("INSERT INTO shareRestrictions VALUES (?, ?, ?)");
          for (const row of latest.moderation.restrictions) {
            if (restored.get(row.project)) restriction.run(row.project, row.blocked, row.changedAt);
          }
          const report = db.query("INSERT INTO shareReports (id, project, token, version, reason, reportedAt, status, reviewedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
          for (const row of latest.moderation.reports) {
            if (restored.get(row.project)) report.run(row.id, row.project, row.token, row.version, row.reason, row.reportedAt, row.status, row.reviewedAt);
          }
        }
        check(db);
      })();
    });
    // 重写恢复文件，使旧快照的空闲页同样不携带已永久删除的内容。
    withDb(target, false, db => db.exec("VACUUM"));
    return target;
  } catch (error) {
    await unlink(target);
    throw error;
  }
}

const [action, sourceArg, destinationArg, liveArg] = process.argv.slice(2);
if (process.platform !== "win32") process.umask(0o077);
if (action === "verify" && sourceArg && !destinationArg) {
  withDb(resolve(sourceArg), true, check);
  console.log("备份完整性检查通过");
} else if (sourceArg && destinationArg && (action === "backup" || action === "restore")) {
  const source = resolve(sourceArg);
  const destination = resolve(destinationArg);
  console.log(action === "backup" ? await backup(source, destination) : await restore(source, destination, liveArg ? resolve(liveArg) : undefined));
} else {
  throw new Error("用法：backup <源数据库> <备份目录> | verify <备份文件> | restore <备份文件> <新文件> [当前数据库]");
}
