import type { Database } from "bun:sqlite";
import { statfs } from "@toonflow/file";
import type { PilotMetricsSummary } from "./pilotMetrics";

export function createOperations(db: Database, directory: string) {
  db.exec(`CREATE TABLE IF NOT EXISTS generationAccess (slot INTEGER PRIMARY KEY, paused INTEGER NOT NULL, changed INTEGER NOT NULL);
    INSERT OR IGNORE INTO generationAccess VALUES (1, 0, 0);`);
  let saves = 0;
  let failedSaves = 0;
  const access = db.query<{ paused: number; changed: number }, []>("SELECT paused, changed FROM generationAccess WHERE slot = 1");
  function paused() { return access.get()!.paused === 1; }
  function setPaused(value: boolean) {
    db.query("UPDATE generationAccess SET paused = ?, changed = ? WHERE slot = 1 AND paused <> ?")
      .run(Number(value), Date.now(), Number(value));
  }
  function trackSave(status: number) {
    saves++;
    if (status >= 400) failedSaves++;
  }
  async function summary() {
    const time = new Date();
    const today = Date.UTC(time.getUTCFullYear(), time.getUTCMonth(), time.getUTCDate());
    const counts = db.query<{
      pending: number; oldestQueued: number | null; review: number; resultRetries: number; confirmedToday: number; estimatedToday: number;
    }, [number, number]>(`
      SELECT COUNT(CASE WHEN state IN ('queued','submitting','running','saving') THEN 1 END) AS pending,
        MIN(CASE WHEN state = 'queued' THEN created END) AS oldestQueued,
        COUNT(CASE WHEN state = 'unknown' THEN 1 END) AS review,
        COUNT(CASE WHEN state IN ('saving','unknown') AND retries > 0 THEN 1 END) AS resultRetries,
        COALESCE(SUM(CASE WHEN created >= ? THEN confirmedAmount END), 0) AS confirmedToday,
        COALESCE(SUM(CASE WHEN created >= ? AND chargeState IN ('held','estimated') THEN estimate END), 0) AS estimatedToday
      FROM jobs
    `).get(today, today)!;
    const fs = await statfs(directory);
    return {
      ...counts, saves, failedSaves, paused: paused(), uptime: Math.floor(process.uptime()),
      diskFreePercent: fs.blocks ? Math.round(fs.bavail * 100 / fs.blocks) : null,
      queuedSeconds: counts.oldestQueued ? Math.floor((Date.now() - counts.oldestQueued) / 1000) : 0,
    };
  }
  return { paused, setPaused, trackSave, summary };
}

export type OperationsSummary = Awaited<ReturnType<ReturnType<typeof createOperations>["summary"]>> & { pilot: PilotMetricsSummary };
