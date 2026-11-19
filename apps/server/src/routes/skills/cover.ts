import { Router } from "express";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { error } from "@/lib/responseFormat";

const router = Router();

export default router.get("/", validateFields({
  name: z.string().min(1).max(1024),
  revision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}, "query"), async (req, res) => {
  const name = req.query.name as string;
  const bundledNames = req.app.locals.bundledSkillNames as Set<string> | undefined;
  const cover = bundledNames?.has(name) ? undefined : await u.skillFile.readCover(name);
  if (!cover) return res.status(404).json(error("技能封面不存在", null, 404));
  res.set("Content-Security-Policy", "sandbox").type(cover.mimeType).send(cover.bytes);
});
