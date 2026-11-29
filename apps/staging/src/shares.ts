import type { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { initializeShareModerationData } from "../ops/projectData";
import { projectShareSnapshot } from "./shareSnapshot";
import type { ShareSelection, ShareSnapshot, ShareView } from "./shareSnapshot";
import type { ProjectView } from "./pilotCanvas";

type ShareRow = { token: string; published: number; sourceRevision: number; snapshot: string };
type PublicShareRow = ShareRow & { project: string };
const validToken = /^[a-f0-9]{64}$/;
const isAvailable = `projects.deletedAt IS NULL
  AND NOT EXISTS (SELECT 1 FROM shareRevocations WHERE shareRevocations.token = canvasShares.token)
  AND NOT EXISTS (SELECT 1 FROM shareRestrictions WHERE shareRestrictions.project = canvasShares.project AND blocked = 1)`;
export function createShares(db: Database) {
  initializeShareModerationData(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS canvasShares (
      project TEXT PRIMARY KEY REFERENCES projects(id), token TEXT NOT NULL UNIQUE,
      published INTEGER NOT NULL, sourceRevision INTEGER NOT NULL, snapshot TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sharedAssets (
      project TEXT NOT NULL REFERENCES canvasShares(project), asset TEXT NOT NULL REFERENCES assets(id),
      PRIMARY KEY (project, asset)
    );
    CREATE TABLE IF NOT EXISTS shareRevocations (
      token TEXT PRIMARY KEY, revoked INTEGER NOT NULL
    );
  `);
  const byProject = db.query<ShareRow, [string]>("SELECT token, published, sourceRevision, snapshot FROM canvasShares WHERE project = ?");
  const byToken = db.query<PublicShareRow, [string]>(`
    SELECT project, token, published, sourceRevision, snapshot FROM canvasShares JOIN projects ON projects.id = canvasShares.project
    WHERE token = ? AND ${isAvailable}
  `);
  const active = db.query<{ active: number }, [string]>(`
    SELECT 1 AS active FROM canvasShares JOIN projects ON projects.id = canvasShares.project
    WHERE token = ? AND ${isAvailable}
  `);
  const selectedAssets = db.query(`SELECT assets.mime, assets.bytes
    FROM canvasShares JOIN sharedAssets ON sharedAssets.project = canvasShares.project
    JOIN assets ON assets.id = sharedAssets.asset AND assets.project = canvasShares.project
    JOIN projects ON projects.id = canvasShares.project
    WHERE canvasShares.token = ? AND assets.id = ? AND ${isAvailable}
  `);

  function view(row?: ShareRow | null): ShareView | null {
    return row ? { ...row, snapshot: JSON.parse(row.snapshot) as ShareSnapshot } : null;
  }

  const publish = db.transaction((project: ProjectView, selection: ShareSelection): ShareView | null => {
    const snapshot = projectShareSnapshot(project, selection);
    if (snapshot.nodes.length !== selection.nodes.length) return null;
    const prior = byProject.get(project.id);
    const token = prior?.token ?? randomBytes(32).toString("hex");
    const published = Math.max(Date.now(), (prior?.published ?? 0) + 1);
    db.query(`INSERT INTO canvasShares (project, token, published, sourceRevision, snapshot) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(project) DO UPDATE SET published = excluded.published, sourceRevision = excluded.sourceRevision, snapshot = excluded.snapshot`)
      .run(project.id, token, published, project.revision, JSON.stringify(snapshot));
    db.query("DELETE FROM sharedAssets WHERE project = ?").run(project.id);
    const insertAsset = db.query("INSERT INTO sharedAssets (project, asset) VALUES (?, ?)");
    for (const id of new Set(snapshot.nodes.flatMap(node => node.media ? [node.media.id] : []))) insertAsset.run(project.id, id);
    return { token, published, sourceRevision: project.revision, snapshot };
  });

  const revoke = db.transaction((project: string) => {
    const share = byProject.get(project);
    if (!share) return;
    db.query("INSERT OR IGNORE INTO shareRevocations (token, revoked) VALUES (?, ?)").run(share.token, Date.now());
    db.query("DELETE FROM sharedAssets WHERE project = ?").run(project);
    db.query("DELETE FROM canvasShares WHERE project = ?").run(project);
  });

  return {
    byProject: (project: string) => view(byProject.get(project)),
    publicShare: (token: string) => validToken.test(token) ? byToken.get(token) : null,
    publicView: (token: string) => {
      const row = validToken.test(token) ? byToken.get(token) : null;
      if (row) return { ...JSON.parse(row.snapshot) as ShareSnapshot, published: row.published };
    },
    active: (token: string) => validToken.test(token) && !!active.get(token),
    publicAsset: (token: string, id: string) => validToken.test(token)
      ? selectedAssets.get(token, id) as { mime: string; bytes: Uint8Array } | null : null,
    publish, revoke,
  };
}
