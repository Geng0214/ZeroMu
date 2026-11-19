import { Router } from "express";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { error, success } from "@/lib/responseFormat";

const router = Router();

export default router.put("/", validateFields({
  name: z.string().min(1).max(1024),
  data: z.string().min(1).max(Math.ceil(u.skillFile.maxCoverBytes / 3) * 4).base64().nullable(),
}), async (req, res) => {
  if (!u.workspace.isLocalWorkspaceRequest(req)) return res.status(403).json(error("请在桌面端或服务器本机设置技能封面", null, 403));
  const { name, data } = req.body as { name: string; data: string | null };
  const bundledNames = req.app.locals.bundledSkillNames as Set<string> | undefined;
  if (bundledNames?.has(name)) return res.status(403).json(error("内置技能不能更换封面", null, 403));
  const release = u.workspaceFile.lockWorkspaceFiles([u.skillFile.directory()]);
  try {
    await u.skillFile.setCover(name, data === null ? null : Buffer.from(data, "base64"));
    res.json(success(null, data === null ? "已恢复技能封面" : "技能封面已保存"));
  } finally { release(); }
});
