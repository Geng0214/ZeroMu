import { Router } from "express";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { error, success } from "@/lib/responseFormat";

const router = Router();

export default router.put("/", validateFields({
  name: z.string().min(1).max(1024),
  displayName: z.string().trim().min(1).max(80).refine(value => !/[\u0000-\u001f\u007f\u2028\u2029]/u.test(value), "请输入 1 至 80 个字符的单行名称"),
}), async (req, res) => {
  if (!u.workspace.isLocalWorkspaceRequest(req)) return res.status(403).json(error("请在桌面端或服务器本机修改技能名称", null, 403));
  const { name, displayName } = req.body as { name: string; displayName: string };
  const release = u.workspaceFile.lockWorkspaceFiles([u.skillFile.directory()]);
  try {
    await u.skillFile.setDisplayName(name, displayName.trim());
    res.json(success(null, "技能名称已保存"));
  } finally { release(); }
});
