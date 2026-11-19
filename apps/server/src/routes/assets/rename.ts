import { Router } from "express";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";

const router = Router();

export default router.post("/", validateFields({ directory: z.string().min(1).max(4096), path: z.string().min(1).max(4096), target: z.string().min(1).max(4096) }), async (req, res) => {
  const workspace = await u.workspace.resolveWorkspace(req, req.body.directory);
  await u.assets.moveAsset(req.body.path, req.body.target, workspace);
  res.json(success());
});
