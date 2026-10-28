import { lstat } from "@toonflow/file";
import { sendFile } from "@/utils/fileHttp";
import { Router } from "express";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";

const router = Router();

export default router.get("/", validateFields({ directory: z.string().min(1).max(4096), path: z.string().max(4096) }, "query"), async (req, res, next) => {
  const { path } = await u.workspaceFile.resolveWorkspaceFile(req, req.query.directory as string, req.query.path as string);
  const stats = await lstat(path);
  if (!stats.isFile()) throw Object.assign(new Error("只能读取文件"), { status: 400 });
  // 即使 HTML/SVG 被直接打开，也不能继承本地应用权限执行脚本。
  // X-Toonflow-Mtime 用毫秒给出修改时间：Last-Modified 只有整秒，并发写入比对需要更细的粒度。
  res.set({ "Cache-Control": "no-store", "Content-Security-Policy": "sandbox", "X-Content-Type-Options": "nosniff", "X-Toonflow-Mtime": String(stats.mtimeMs) });
  await sendFile(res, path, { dotfiles: "allow" }, err => { if (err) next(err); });
});
