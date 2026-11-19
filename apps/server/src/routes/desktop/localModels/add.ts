import { Router } from "express";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import type { LocalModelAddInput } from "@/types/desktop";

export default Router().post("/", validateFields({
  type: z.enum(["image", "video"]),
  modelId: z.uuid(),
  textEncoderId: z.uuid().optional(),
  vaeId: z.uuid().optional(),
}), async (req, res) => {
  const { type, modelId, textEncoderId, vaeId }: LocalModelAddInput = req.body;
  if (type === "image" && (textEncoderId !== undefined || vaeId !== undefined)) {
    throw Object.assign(new Error("生图模型不接受视频配套权重"), { status: 400 });
  }
  const result = await u.desktop.addLocalModel(req, { type, modelId, textEncoderId, vaeId });
  u.mediaTasks.scheduleQueuedTasks();
  res.json(success(result));
});
