import { Router } from "express";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { error, success } from "@/lib/responseFormat";

const router = Router();

export default router.delete("/", validateFields({ name: z.string().min(1).max(1024) }), async (req, res) => {
  if (!u.workspace.isLocalWorkspaceRequest(req)) return res.status(403).json(error("请在桌面端或服务器本机卸载技能", null, 403));
  const { name } = req.body as { name: string };
  const bundledNames = req.app.locals.bundledSkillNames as ReadonlySet<string> | undefined;
  const optionalBundledNames = req.app.locals.uninstallableBundledSkillNames as ReadonlySet<string> | undefined;
  const bundled = bundledNames?.has(name) ?? false;
  if (bundled && !optionalBundledNames?.has(name)) return res.status(403).json(error("系统所需的内置技能不能卸载", null, 403));
  const release = u.workspaceFile.lockWorkspaceFiles([u.skillFile.directory()]);
  try {
    await u.skillFile.uninstall(name, bundled);
    res.json(success(null, "技能已卸载"));
  } finally { release(); }
});
