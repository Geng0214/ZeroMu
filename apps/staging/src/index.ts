import { Database } from "bun:sqlite";
import express from "express";
import type { ErrorRequestHandler } from "express";
import { dirname, resolve } from "node:path";
import { mkdir, readdir, stat } from "@toonflow/file";
import { guestGeneration } from "./guestGeneration";

const port = Number(process.env.PORT ?? 5181);
const origin = new URL(process.env.ZEROMU_STAGING_ORIGIN ?? process.env.RENDER_EXTERNAL_URL ?? "http://127.0.0.1:" + port);
const secure = origin.protocol === "https:";
if (!secure && !["127.0.0.1", "localhost"].includes(origin.hostname)) throw new Error("远程预发布必须使用 HTTPS");
const dataPath = process.env.ZEROMU_STAGING_DB;
if (!dataPath) throw new Error("请设置持久的 ZEROMU_STAGING_DB 路径");
const dataDirectory = dirname(dataPath);
const browserBuild = process.env.ZEROMU_BROWSER_WEB === "1";
const root = resolve(import.meta.dir, browserBuild ? "../../../build/browser" : "../dist");
const nodeRoot = resolve(import.meta.dir, "../../../build/nodes");
const nodeLabels: Record<string, string> = {
  textNode: "文本", imageNode: "图片", imageGenerationNode: "图片生成", videoNode: "视频",
  videoGenerationNode: "视频生成", audioNode: "音频", audioGenerationNode: "音频生成", director3dNode: "三维导演",
  frameAnalysisNode: "分镜分析",
};
const builtNodes = browserBuild ? (await readdir(nodeRoot)).filter(name => name.endsWith(".umd.js"))
  .map(name => name.slice(0, -7)).filter(name => Object.hasOwn(nodeLabels, name)) : [];
await stat(resolve(root, "index.html"));
await mkdir(dataDirectory, { recursive: true });
if (process.env.RENDER && (!dataPath.startsWith("/var/data/") || !(await stat("/var/data")).isDirectory())) {
  throw new Error("Render 持久盘未挂载");
}

const db = new Database(resolve(dataDirectory, "guestGeneration.sqlite"), { strict: true });
db.exec("PRAGMA journal_mode = DELETE; PRAGMA secure_delete = ON;");
const app = express();
app.disable("x-powered-by");
app.set("trust proxy", "loopback");
app.use((_req, res, next) => {
  res.set({
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex, nofollow",
    "Content-Security-Policy": "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; style-src 'self' 'unsafe-inline'; form-action 'self'",
  });
  next();
});
app.get("/health", (_req, res) => {
  db.query("SELECT 1").get();
  res.json({ ok: true });
});
if (browserBuild) {
  app.get("/api/nodes/get", (_req, res) => res.json({ code: 200, data: builtNodes.map(name => ({
    name, displayName: nodeLabels[name], enabled: true, canConfigure: false, config: {}, url: "/api/nodes/files?name=" + name,
  })) }));
  app.get("/api/nodes/files", (req, res) => {
    const name = req.query.name;
    if (typeof name !== "string" || !builtNodes.includes(name)) return res.sendStatus(404);
    return res.sendFile(name + ".umd.js", { root: nodeRoot });
  });
}
app.use("/api", (req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD" && req.get("origin") !== origin.origin) {
    return res.status(403).json({ message: "请从预发布网站重新打开页面" });
  }
  next();
}, guestGeneration(db, origin), (_req, res) => res.sendStatus(404));
app.use(express.static(root));
const handleError: ErrorRequestHandler = (cause, _req, res, next) => {
  if (res.headersSent) return next(cause);
  if (cause?.status === 413) res.status(413).json({ message: "文件超过体积限制" });
  else if (cause?.status === 400) res.status(400).json({ message: "请求格式无效" });
  else {
    console.error("预发布请求处理失败");
    res.status(500).json({ message: "预发布服务暂时无法完成操作" });
  }
};
app.use(handleError);
app.listen(port, process.env.RENDER && secure ? "0.0.0.0" : "127.0.0.1", () => console.log("零幕预发布已监听 " + port));
