import type { Database } from "bun:sqlite";
import { purgeProjectContent } from "../ops/projectData";
import type { ProjectDeletion } from "../ops/projectData";

const activeProjectLimit = 5;
const retainedProjectLimit = 10;

export type TrashedProject = { id: string; name: string; deletedAt: number };

export function createProjectLifecycle(db: Database, revokeShare: (project: string) => void) {
  const project = db.query<ProjectDeletion, [string, string]>("SELECT id, ownerId, deletedAt, purgedAt FROM projects WHERE id = ? AND ownerId = ?");
  const listTrash = db.query<TrashedProject, [string]>(
    "SELECT id, name, deletedAt FROM projects WHERE ownerId = ? AND deletedAt IS NOT NULL AND purgedAt IS NULL ORDER BY deletedAt DESC",
  );
  const count = db.query<{ active: number; retained: number }, [string]>(`
    SELECT COUNT(CASE WHEN deletedAt IS NULL THEN 1 END) AS active, COUNT(*) AS retained
    FROM projects WHERE ownerId = ? AND purgedAt IS NULL
  `);
  const inFlight = db.query("SELECT 1 FROM jobs WHERE project = ? AND state IN ('queued', 'submitting', 'running', 'saving') LIMIT 1");

  function createLimit(ownerId: string) {
    const usage = count.get(ownerId)!;
    if (usage.active >= activeProjectLimit) return "工作台最多同时保留 5 张画布";
    if (usage.retained >= retainedProjectLimit) return "工作台与回收站合计最多保留 10 张画布，请清理回收站";
  }

  const trash = db.transaction((id: string, ownerId: string): string | undefined => {
    const row = project.get(id, ownerId);
    if (!row || row.purgedAt !== null) return "missing";
    if (row.deletedAt !== null) return;
    if (inFlight.get(id)) return "等该画布的生成任务结束后再移入回收站";
    revokeShare(id);
    db.query("UPDATE projects SET deletedAt = ?, revision = revision + 1 WHERE id = ?").run(Date.now(), id);
  });

  const restore = db.transaction((id: string, ownerId: string): string | undefined => {
    const row = project.get(id, ownerId);
    if (!row || row.purgedAt !== null) return "missing";
    if (row.deletedAt === null) return;
    if (count.get(ownerId)!.active >= activeProjectLimit) return "工作台已满，请先移出一张画布";
    db.query("UPDATE projects SET deletedAt = NULL, revision = revision + 1 WHERE id = ?").run(id);
  });

  const purge = db.transaction((id: string, ownerId: string): string | undefined => {
    const row = project.get(id, ownerId);
    if (!row || row.deletedAt === null) return "missing";
    if (row.purgedAt !== null) return;
    if (inFlight.get(id) || db.query("SELECT 1 FROM jobs WHERE project = ? AND (state = 'unknown' OR chargeState = 'held') LIMIT 1").get(id)) {
      return "该画布存在尚未核对的生成任务，请等任务处理完再永久删除";
    }
    revokeShare(id);
    purgeProjectContent(db, id, row.deletedAt, Date.now());
  });

  return { trashList: (ownerId: string) => listTrash.all(ownerId), createLimit, trash, restore, purge };
}
