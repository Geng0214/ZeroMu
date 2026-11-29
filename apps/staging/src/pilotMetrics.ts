import type { Database } from "bun:sqlite";

const dayMs = 24 * 60 * 60 * 1000;

export function createPilotMetrics(db: Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS pilotTracking (slot INTEGER PRIMARY KEY, started INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS pilotRegistrations (account TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE, registered INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS pilotJobOutcomes (job TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE, finished INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS pilotSaveDays (day INTEGER PRIMARY KEY, attempts INTEGER NOT NULL, failed INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS recordPilotRegistration AFTER INSERT ON accounts WHEN NEW.id <> 'owner'
    BEGIN
      INSERT INTO pilotRegistrations VALUES (NEW.id, CAST(unixepoch('subsec') * 1000 AS INTEGER));
    END;
    CREATE TRIGGER IF NOT EXISTS recordPilotJobOutcome AFTER UPDATE OF state ON jobs
    WHEN OLD.state <> NEW.state AND NEW.state IN ('complete', 'failed', 'rejected')
      AND EXISTS (SELECT 1 FROM projects WHERE id = NEW.project AND ownerId <> 'owner')
    BEGIN
      INSERT OR IGNORE INTO pilotJobOutcomes VALUES (NEW.id, NEW.updated);
    END;
  `);
  db.query("INSERT OR IGNORE INTO pilotTracking VALUES (1, ?)").run(Date.now());
  const started = db.query<{ started: number }, []>("SELECT started FROM pilotTracking WHERE slot = 1").get()!.started;
  const recordSave = db.query(`
    INSERT INTO pilotSaveDays (day, attempts, failed) VALUES (?, 1, ?)
    ON CONFLICT(day) DO UPDATE SET attempts = attempts + 1, failed = failed + excluded.failed
  `);
  const saveStats = db.query<{ attempts: number; failed: number }, [number, number]>(`
    SELECT COALESCE(SUM(attempts), 0) AS attempts, COALESCE(SUM(failed), 0) AS failed
    FROM pilotSaveDays WHERE day BETWEEN ? AND ?
  `);
  const registrationStats = db.query<{ registered: number; firstWorks: number }, [number, number, number]>(`
    SELECT COUNT(*) AS registered, COUNT(CASE WHEN EXISTS (
      SELECT 1 FROM projects JOIN jobs ON jobs.project = projects.id JOIN pilotJobOutcomes ON pilotJobOutcomes.job = jobs.id
      WHERE projects.ownerId = pilotRegistrations.account AND jobs.state = 'complete'
        AND pilotJobOutcomes.finished BETWEEN pilotRegistrations.registered AND ?
    ) THEN 1 END) AS firstWorks
    FROM pilotRegistrations WHERE registered BETWEEN ? AND ?
  `);
  const generationStats = db.query<{ finished: number; completed: number }, [number, number]>(`
    SELECT COUNT(*) AS finished, COUNT(CASE WHEN jobs.state = 'complete' THEN 1 END) AS completed
    FROM pilotJobOutcomes JOIN jobs ON jobs.id = pilotJobOutcomes.job WHERE pilotJobOutcomes.finished BETWEEN ? AND ?
  `);
  // ACT: 试用期按项目汇总任务历史。未被观测到的早期成功结果仍表示项目之前已经完成。
  const projectCostStats = db.query<{ completed: number; settled: number; charged: number }, [number, number]>(`
    WITH firstWorks AS (
      SELECT jobs.project, MIN(COALESCE(pilotJobOutcomes.finished, 0)) AS firstFinished
      FROM jobs JOIN projects ON projects.id = jobs.project
      LEFT JOIN pilotJobOutcomes ON pilotJobOutcomes.job = jobs.id
      WHERE jobs.state = 'complete' AND projects.ownerId <> 'owner'
      GROUP BY jobs.project
    ), costs AS (
      SELECT jobs.project, SUM(COALESCE(jobs.confirmedAmount, 0)) AS charged,
        COUNT(CASE WHEN jobs.chargeState NOT IN ('confirmed', 'released') OR jobs.confirmedAmount IS NULL THEN 1 END) AS pending
      FROM jobs JOIN firstWorks ON firstWorks.project = jobs.project
      WHERE firstFinished BETWEEN ? AND ?
      GROUP BY jobs.project
    )
    SELECT COUNT(*) AS completed, COUNT(CASE WHEN pending = 0 THEN 1 END) AS settled,
      COALESCE(SUM(CASE WHEN pending = 0 THEN charged END), 0) AS charged FROM costs
  `);

  function trackSave(status: number) {
    try {
      recordSave.run(Math.floor(Date.now() / dayMs), Number(status >= 400));
    } catch {
      console.error("试用画布保存指标写入失败");
    }
  }

  function summary() {
    const now = Date.now();
    const today = Math.floor(now / dayMs);
    const from = Math.max(started, (today - 6) * dayMs);
    const { completed, settled, charged } = projectCostStats.get(from, now)!;
    return {
      from,
      registrations: registrationStats.get(now, from, now)!,
      saves: saveStats.get(Math.floor(from / dayMs), today)!,
      generation: generationStats.get(from, now)!,
      costs: { completed, settled, average: settled ? charged / settled : null },
    };
  }
  return { trackSave, summary };
}

export type PilotMetricsSummary = ReturnType<ReturnType<typeof createPilotMetrics>["summary"]>;
