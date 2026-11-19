import { Router } from "express";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";

export default Router().post("/", validateFields({
  kind: z.enum(["image", "video", "textEncoder", "vae"]),
}), async (req, res) => {
  const selection = await u.desktop.getDesktopRuntime(req).selectLocalModelFile(req.body.kind);
  res.json(success({ selection }));
});
