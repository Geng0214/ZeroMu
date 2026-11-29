import type { Database } from "bun:sqlite";

const emptyCanvas = JSON.stringify({ toonflowCanvas: true, nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } });

export type ProjectDeletion = { id: string; ownerId: string; deletedAt: number | null; purgedAt: number | null };
export type ShareRestriction = { project: string; blocked: number; changedAt: number };
export type StoredShareReport = {
  id: string; project: string; token: string; version: number; reason: string; reportedAt: number; status: string; reviewedAt: number | null;
};

export function initializeShareModerationData(db: Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS shareRestrictions (
      project TEXT PRIMARY KEY REFERENCES projects(id), blocked INTEGER NOT NULL, changedAt INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS shareReports (
      id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id), token TEXT NOT NULL,
      version INTEGER NOT NULL, reason TEXT NOT NULL, reportedAt INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', reviewedAt INTEGER, UNIQUE(token, version, reason)
    );
  `);
}

export function initializeProjectLifecycle(db: Database) {
  const columns = new Set(db.query<{ name: string }, []>("PRAGMA table_info(projects)").all().map(column => column.name));
  db.transaction(() => {
    if (!columns.has("deletedAt")) db.exec("ALTER TABLE projects ADD COLUMN deletedAt INTEGER");
    if (!columns.has("purgedAt")) db.exec("ALTER TABLE projects ADD COLUMN purgedAt INTEGER");
  })();
}

export function purgeProjectContent(db: Database, id: string, deletedAt: number, purgedAt: number) {
  const tables = new Set(db.query<{ name: string }, []>("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(table => table.name));
  // 备份可能早于生成任务表迁移，先清理关联素材，再更新删除记录。
  if (tables.has("jobResults")) {
    db.query("DELETE FROM jobResults WHERE job IN (SELECT id FROM jobs WHERE project = ?)").run(id);
    db.query("UPDATE jobs SET sourceAssetId = NULL, frameToken = NULL, frameExpires = NULL WHERE project = ?").run(id);
  }
  if (tables.has("providerImages")) {
    db.query("DELETE FROM providerImages WHERE job IN (SELECT id FROM jobs WHERE project = ?)").run(id);
  }
  if (tables.has("jobs")) {
    db.query("UPDATE jobs SET prompt = '', assetId = NULL, message = NULL WHERE project = ?").run(id);
  }
  if (tables.has("jobReviews")) {
    db.query("UPDATE jobReviews SET note = '' WHERE job IN (SELECT id FROM jobs WHERE project = ?)").run(id);
  }
  if (tables.has("generationScreening")) db.query("DELETE FROM generationScreening WHERE job IN (SELECT id FROM jobs WHERE project = ?)").run(id);
  if (tables.has("shareReports")) db.query("DELETE FROM shareReports WHERE project = ?").run(id);
  if (tables.has("shareRestrictions")) db.query("DELETE FROM shareRestrictions WHERE project = ?").run(id);
  db.query("DELETE FROM assets WHERE project = ?").run(id);
  const hasRevision = db.query<{ name: string }, []>("PRAGMA table_info(projects)").all().some(column => column.name === "revision");
  db.query(`UPDATE projects SET canvas = ?, name = ?, deletedAt = ?, purgedAt = ?${hasRevision ? ", revision = revision + 1" : ""} WHERE id = ?`)
    .run(emptyCanvas, "已永久删除的画布", deletedAt, purgedAt, id);
}
