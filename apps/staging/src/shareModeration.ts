import type { Database } from "bun:sqlite";
import { z } from "zod";
import { reportReasons } from "./shareSnapshot";
import type { ShareReportReason } from "./shareSnapshot";
import type { createShares } from "./shares";

export const shareReportInput = z.object({
  version: z.number().int().positive(),
  reason: z.enum(Object.keys(reportReasons) as ShareReportReason[]),
});

export const shareReviewInput = z.object({ action: z.enum(["dismiss", "remove"]) });
type ReportStatus = "pending" | "dismissed" | "removed";
type ReportRow = {
  id: string; project: string; token: string; version: number; reason: ShareReportReason;
  reportedAt: number; status: ReportStatus; reviewedAt: number | null;
};
export type ShareReportsView = {
  reports: (ReportRow & { name: string; current: number })[];
  restricted: { id: string; name: string }[];
};

export function createShareModeration(db: Database, shares: ReturnType<typeof createShares>) {
  const byId = db.query<ReportRow, [string]>("SELECT * FROM shareReports WHERE id = ?");
  const restriction = db.query<{ blocked: number }, [string]>("SELECT blocked FROM shareRestrictions WHERE project = ?");
  const setRestriction = db.query(`INSERT INTO shareRestrictions (project, blocked, changedAt) VALUES (?, ?, ?)
    ON CONFLICT(project) DO UPDATE SET blocked = excluded.blocked, changedAt = excluded.changedAt`);

  function report(token: string, input: z.infer<typeof shareReportInput>) {
    const current = shares.publicShare(token);
    if (!current) return 404;
    if (current.published !== input.version) return 409;
    // ACT: 同一分享版本的同类投诉只保留一条，避免保存访客身份或重复记录。
    db.query(`INSERT INTO shareReports (id, project, token, version, reason, reportedAt) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(token, version, reason) DO NOTHING`).run(crypto.randomUUID(), current.project, token, input.version, input.reason, Date.now());
    return 200;
  }

  const review = db.transaction((id: string, action: z.infer<typeof shareReviewInput>["action"]) => {
    const item = byId.get(id);
    if (!item) return 404;
    if (item.status !== "pending") return 409;
    const now = Date.now();
    if (action === "dismiss") {
      db.query("UPDATE shareReports SET status = 'dismissed', reviewedAt = ? WHERE id = ?").run(now, id);
      return 200;
    }
    const current = shares.publicShare(item.token);
    if (current?.project !== item.project || current.published !== item.version) return 409;
    setRestriction.run(item.project, 1, now);
    shares.revoke(item.project);
    db.query("UPDATE shareReports SET status = 'removed', reviewedAt = ? WHERE token = ? AND version = ? AND status = 'pending'")
      .run(now, item.token, item.version);
    return 200;
  });

  function list(): ShareReportsView {
    const reports = db.query<ShareReportsView["reports"][number], []>(`
      SELECT shareReports.*, projects.name, (canvasShares.project IS NOT NULL) AS current
      FROM shareReports JOIN projects ON projects.id = shareReports.project
      LEFT JOIN canvasShares ON canvasShares.project = shareReports.project AND canvasShares.token = shareReports.token
        AND canvasShares.published = shareReports.version
      ORDER BY (status = 'pending') DESC, reportedAt DESC LIMIT 100
    `).all();
    const restricted = db.query<ShareReportsView["restricted"][number], []>(`
      SELECT projects.id, projects.name FROM shareRestrictions JOIN projects ON projects.id = shareRestrictions.project
      WHERE blocked = 1 AND projects.purgedAt IS NULL ORDER BY changedAt DESC
    `).all();
    return { reports, restricted };
  }

  return {
    report, review, list,
    blocked: (project: string) => restriction.get(project)?.blocked === 1,
    release: (project: string) => db.query("UPDATE shareRestrictions SET blocked = 0, changedAt = ? WHERE project = ? AND blocked = 1")
      .run(Date.now(), project).changes > 0,
  };
}
