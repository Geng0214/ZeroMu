import { lstat } from "@toonflow/file";
import { sendFile } from "@/utils/fileHttp";
import { basename } from "node:path";
import { Router } from "express";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";

const router = Router();

export default router.get("/", validateFields({ directory: z.string().min(1).max(4096).optional(), path: z.string().min(1).max(4096), download: z.literal("true").optional() }, "query"), async (req, res, next) => {
  const selected = u.workspaceProjects.selectedWorkspace();
  const requested = req.query.directory as string || selected;
  // 图片/视频标签不能添加工作区请求头；仅放行已授权的当前素材库，其余目录仍走边界校验。
  const workspace = requested === selected ? selected : await u.workspace.resolveWorkspace(req, requested);
  const root = await u.assets.getAssetsDirectory(workspace);
  const { directory, path } = await u.workspaceFile.resolveWorkspacePath(root, req.query.path as string);
  u.workspaceFile.protectWorkspaceRoot(directory, path);
  if (!(await lstat(path)).isFile()) throw Object.assign(new Error("只能读取文件"), { status: 400 });
  if (req.query.download === "true") res.attachment(basename(path));
  res.set({ "Cache-Control": "no-store", "Content-Security-Policy": "sandbox", "X-Content-Type-Options": "nosniff" });
  await sendFile(res, path, { dotfiles: "allow" }, err => { if (err) next(err); });
});
