import type { Database } from "bun:sqlite";
import { z } from "zod";

export const screeningDecision = z.object({ stage: z.enum(["input", "output"]), approved: z.boolean() });
export type ScreeningDecision = z.infer<typeof screeningDecision>;
type ScreenedJob = {
  id: string; kind: "image" | "video"; prompt: string; stage: ScreeningDecision["stage"];
  projectName: string; username: string; mime: string | null;
};

export function createGenerationScreening(db: Database) {
  const enabled = process.env.ZEROMU_GENERATION_REVIEW === "1";
  db.exec(`
    CREATE TABLE IF NOT EXISTS generationScreeningPolicy (slot INTEGER PRIMARY KEY, enabled INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS generationScreening (
      job TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
      stage TEXT NOT NULL CHECK (stage IN ('input', 'running', 'output')),
      mime TEXT, bytes BLOB
    );
    CREATE TRIGGER IF NOT EXISTS clearGenerationScreening AFTER UPDATE OF state ON jobs
    WHEN NEW.state IN ('complete', 'failed', 'rejected', 'cancelled')
    BEGIN
      DELETE FROM generationScreening WHERE job = NEW.id;
    END;
  `);
  db.query(`INSERT INTO generationScreeningPolicy VALUES (1, ?)
    ON CONFLICT(slot) DO UPDATE SET enabled = excluded.enabled WHERE enabled <> excluded.enabled`).run(Number(enabled));
  const findStage = db.query<{ stage: "input" | "running" | "output" }, [string]>("SELECT stage FROM generationScreening WHERE job = ?");
  const asset = db.query<{ mime: string; bytes: Uint8Array }, [string]>(`
    SELECT CASE WHEN screening.stage = 'input' THEN source.mime ELSE screening.mime END AS mime,
      CASE WHEN screening.stage = 'input' THEN source.bytes ELSE screening.bytes END AS bytes
    FROM generationScreening AS screening JOIN jobs ON jobs.id = screening.job
    JOIN projects ON projects.id = jobs.project
    LEFT JOIN assets AS source ON source.id = jobs.sourceAssetId AND source.project = jobs.project
    WHERE jobs.id = ? AND projects.deletedAt IS NULL AND
      ((screening.stage = 'input' AND jobs.state = 'queued' AND source.id IS NOT NULL) OR
       (screening.stage = 'output' AND jobs.state = 'saving' AND screening.bytes IS NOT NULL))
  `);

  function list() {
    const jobs = db.query<ScreenedJob, []>(`
      SELECT jobs.id, jobs.kind, jobs.prompt, screening.stage, projects.name AS projectName, accounts.username,
        CASE WHEN screening.stage = 'input' THEN source.mime ELSE screening.mime END AS mime
      FROM generationScreening AS screening JOIN jobs ON jobs.id = screening.job
      JOIN projects ON projects.id = jobs.project JOIN accounts ON accounts.id = projects.ownerId
      LEFT JOIN assets AS source ON source.id = jobs.sourceAssetId AND source.project = jobs.project
      WHERE projects.deletedAt IS NULL AND
        ((screening.stage = 'input' AND jobs.state = 'queued') OR (screening.stage = 'output' AND jobs.state = 'saving'))
      ORDER BY jobs.created LIMIT 100
    `).all();
    return { enabled, jobs };
  }

  return {
    enabled, list,
    queue: (id: string) => db.query("INSERT INTO generationScreening (job, stage) VALUES (?, 'input')").run(id),
    approveInput: (id: string) => db.query("UPDATE generationScreening SET stage = 'running' WHERE job = ?").run(id),
    stage: (id: string) => findStage.get(id)?.stage,
    asset: (id: string) => asset.get(id),
    saveResult: (id: string, mime: string, bytes: Uint8Array) => db.query(
      "UPDATE generationScreening SET stage = 'output', mime = ?, bytes = ? WHERE job = ? AND stage = 'running'",
    ).run(mime, bytes, id).changes > 0,
  };
}

export type GenerationScreeningView = ReturnType<ReturnType<typeof createGenerationScreening>["list"]>;
