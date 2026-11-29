import type { Database } from "bun:sqlite";
import { createHash, randomBytes } from "node:crypto";
import express from "express";
import type { Request } from "express";
import { z } from "zod";

const ownerId = "owner";
const sessionAge = 8 * 60 * 60 * 1000;
const invitationAge = 24 * 60 * 60 * 1000;
const passwordInput = z.string().min(12).refine(value => Buffer.byteLength(value, "utf8") <= 72);
const accountName = z.string().trim().toLowerCase().regex(/^[a-z][a-z0-9._-]{2,31}$/);
const secretInput = z.string().regex(/^[a-f0-9]{64}$/);
const credentials = z.object({ username: accountName, password: passwordInput });
type Account = { id: string; username: string; passwordHash: string; recoveryHash: string | null };

const newSecret = () => randomBytes(32).toString("hex");
const secretHash = (value: string) => createHash("sha256").update(value).digest("hex");

export async function createAccounts(db: Database, secure: boolean, initialPassword: string | undefined) {
  const router = express.Router();
  const cookieName = secure ? "__Host-zeroMuAccount" : "zeroMuAccount";
  const cookieOptions = { secure, httpOnly: true, sameSite: "strict" as const, path: "/" };
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, passwordHash TEXT NOT NULL, recoveryHash TEXT UNIQUE
    );
    CREATE TABLE IF NOT EXISTS accountSessions (
      id TEXT PRIMARY KEY, accountId TEXT NOT NULL REFERENCES accounts(id), expires INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS accountSessionsByAccount ON accountSessions(accountId);
    CREATE TABLE IF NOT EXISTS invitations (
      id TEXT PRIMARY KEY, expires INTEGER NOT NULL, usedBy TEXT REFERENCES accounts(id)
    );
  `);
  if (!db.query("SELECT 1 FROM accounts WHERE id = ?").get(ownerId)) {
    if (!initialPassword || initialPassword.length < 20 || !passwordInput.safeParse(initialPassword).success) {
      throw new Error("初始化站主账号需要 20–72 字节的 ZEROMU_STAGING_PASSWORD");
    }
    db.query("INSERT INTO accounts (id, username, passwordHash) VALUES (?, ?, ?)").run(ownerId, ownerId, await Bun.password.hash(initialPassword));
  }
  db.transaction(() => {
    const projectColumns = db.query<{ name: string }, []>("PRAGMA table_info(projects)").all().map(column => column.name);
    if (!projectColumns.includes("ownerId")) {
      db.exec("ALTER TABLE projects ADD COLUMN ownerId TEXT REFERENCES accounts(id)");
      db.query("UPDATE projects SET ownerId = ?").run(ownerId);
      db.exec("DELETE FROM sessions");
    }
    if (!projectColumns.includes("revision")) db.exec("ALTER TABLE projects ADD COLUMN revision INTEGER NOT NULL DEFAULT 0");
    db.exec("CREATE INDEX IF NOT EXISTS projectsByOwner ON projects(ownerId, created)");
  })();

  function sessionId(req: Request) {
    const token = req.get("cookie")?.split(";").map(value => value.trim()).find(value => value.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
    return token && secretInput.safeParse(token).success ? secretHash(token) : "";
  }

  let windowEnd = 0;
  let inProgress = 0;
  const attempts = new Map<string, number>();
  const authenticate = express.Router();
  authenticate.use(express.json({ limit: "2kb" }));
  authenticate.use((req, res, next) => {
    const now = Date.now();
    if (now >= windowEnd) {
      windowEnd = now + 60_000;
      attempts.clear();
    }
    const client = req.ip ?? "";
    const count = attempts.get(client) ?? 0;
    if (inProgress >= 4 || count >= 12 || (count === 0 && attempts.size >= 4096)) {
      return res.status(429).json({ message: "尝试次数过多，请稍后再试" });
    }
    attempts.set(client, count + 1);
    inProgress++;
    res.once("close", () => inProgress--);
    next();
  });
  authenticate.post("/login", async (req, res) => {
    const parsed = credentials.safeParse(req.body);
    if (!parsed.success) return res.status(401).json({ message: "账号或密码有误" });
    const { username, password } = parsed.data;
    const account = db.query<Pick<Account, "id" | "passwordHash">, [string]>("SELECT id, passwordHash FROM accounts WHERE username = ?").get(username);
    const hash = account?.passwordHash ?? db.query<Pick<Account, "passwordHash">, [string]>("SELECT passwordHash FROM accounts WHERE id = ?").get(ownerId)!.passwordHash;
    const valid = await Bun.password.verify(password, hash);
    if (!account || !valid) return res.status(401).json({ message: "账号或密码有误" });
    const now = Date.now();
    const token = newSecret();
    db.query("DELETE FROM accountSessions WHERE expires <= ?").run(now);
    const saved = db.query(`INSERT INTO accountSessions (id, accountId, expires)
      SELECT ?, id, ? FROM accounts WHERE id = ? AND passwordHash = ?`).run(secretHash(token), now + sessionAge, account.id, hash);
    if (!saved.changes) return res.status(401).json({ message: "密码已更新，请重新登录" });
    res.cookie(cookieName, token, { ...cookieOptions, maxAge: sessionAge }).json({ ok: true });
  });
  authenticate.post("/register", async (req, res) => {
    const parsed = credentials.extend({ code: secretInput }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "请填写有效的账号名、密码及邀请码" });
    const { username, password, code } = parsed.data;
    const invitationId = secretHash(code);
    const validInvitation = db.query("SELECT 1 FROM invitations WHERE id = ? AND usedBy IS NULL AND expires > ?");
    if (!validInvitation.get(invitationId, Date.now())) return res.status(400).json({ message: "邀请码已使用或过期" });
    if (db.query("SELECT 1 FROM accounts WHERE username = ?").get(username)) return res.status(409).json({ message: "该账号名已被使用" });
    const passwordHash = await Bun.password.hash(password);
    const recoveryCode = newSecret();
    const accountId = crypto.randomUUID();
    const problem = db.transaction(() => {
      if (!validInvitation.get(invitationId, Date.now())) return "invitation";
      const account = db.query("INSERT INTO accounts VALUES (?, ?, ?, ?) ON CONFLICT(username) DO NOTHING")
        .run(accountId, username, passwordHash, secretHash(recoveryCode));
      if (!account.changes) return "username";
      db.query("UPDATE invitations SET usedBy = ? WHERE id = ?").run(accountId, invitationId);
    })();
    if (problem === "invitation") return res.status(400).json({ message: "邀请码已使用或过期" });
    if (problem === "username") return res.status(409).json({ message: "该账号名已被使用" });
    res.status(201).json({ recoveryCode });
  });
  authenticate.post("/recover", async (req, res) => {
    const parsed = credentials.extend({ code: secretInput }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "请填写账号名、恢复码和新密码" });
    const { username, password, code } = parsed.data;
    const hash = secretHash(code);
    const account = db.query<Pick<Account, "id">, [string, string]>("SELECT id FROM accounts WHERE username = ? AND recoveryHash = ?").get(username, hash);
    if (!account) return res.status(400).json({ message: "账号或恢复码有误" });
    const passwordHash = await Bun.password.hash(password);
    const recoveryCode = newSecret();
    const changed = db.transaction(() => {
      const update = db.query("UPDATE accounts SET passwordHash = ?, recoveryHash = ? WHERE id = ? AND recoveryHash = ?")
        .run(passwordHash, secretHash(recoveryCode), account.id, hash);
      if (!update.changes) return false;
      db.query("DELETE FROM accountSessions WHERE accountId = ?").run(account.id);
      return true;
    })();
    if (!changed) return res.status(400).json({ message: "恢复码已使用，请使用新的恢复码" });
    res.clearCookie(cookieName, cookieOptions).json({ recoveryCode });
  });
  router.use((req, res, next) => {
    if (req.method !== "POST" || !["/login", "/register", "/recover"].includes(req.path)) return next();
    authenticate(req, res, next);
  });
  router.use((req, res, next) => {
    const account = db.query<Pick<Account, "id" | "username" | "recoveryHash">, [string, number]>(`
      SELECT accounts.id, accounts.username, accounts.recoveryHash FROM accountSessions
      JOIN accounts ON accounts.id = accountSessions.accountId WHERE accountSessions.id = ? AND accountSessions.expires > ?
    `).get(sessionId(req), Date.now());
    if (!account) return res.status(401).json({ message: "请登录预发布工作台" });
    res.locals.accountId = account.id;
    res.locals.account = { username: account.username, canInvite: account.id === ownerId, canGetRecoveryCode: account.recoveryHash === null };
    next();
  });
  router.post("/logout", (req, res) => {
    db.query("DELETE FROM accountSessions WHERE id = ?").run(sessionId(req));
    res.clearCookie(cookieName, cookieOptions).json({ ok: true });
  });
  router.post("/invitations", (_req, res) => {
    if (res.locals.accountId !== ownerId) return res.sendStatus(404);
    const now = Date.now();
    const active = db.query<{ count: number }, [number]>("SELECT COUNT(*) AS count FROM invitations WHERE usedBy IS NULL AND expires > ?").get(now)!.count;
    if (active >= 25) return res.status(409).json({ message: "有效邀请已达上限，请等已有邀请被使用或过期" });
    const code = newSecret();
    db.query("INSERT INTO invitations (id, expires) VALUES (?, ?)").run(secretHash(code), now + invitationAge);
    res.status(201).json({ code });
  });
  router.post("/recoveryCode", (_req, res) => {
    const recoveryCode = newSecret();
    const saved = db.query("UPDATE accounts SET recoveryHash = ? WHERE id = ? AND recoveryHash IS NULL").run(secretHash(recoveryCode), res.locals.accountId);
    if (!saved.changes) return res.status(409).json({ message: "已签发恢复码，请使用之前保存的恢复码" });
    res.status(201).json({ recoveryCode });
  });
  return router;
}
