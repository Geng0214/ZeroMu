import { Router } from "express";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

const router = Router();

export default router.get("/", async (req, res) => {
  const { skills } = u.skillFile.loadSkillDirectories([u.skillFile.directory()]);
  const bundledNames = req.app.locals.bundledSkillNames as ReadonlySet<string> | undefined;
  const optionalBundledNames = req.app.locals.uninstallableBundledSkillNames as ReadonlySet<string> | undefined;
  const displayNames = u.skillFile.readDisplayNames();
  const items = [];
  for (const skill of skills) {
    const bundled = bundledNames?.has(skill.name) ?? false;
    const canUninstall = !bundled || optionalBundledNames?.has(skill.name) === true;
    const metadata = await u.readSkillMetadata(skill);
    // ACT: 内置技能只读取随包附带的 cover 文件，不接受用户自定义封面（设置接口对内置技能返回 403）。
    const cover = await u.skillFile.readCover(skill.name, skill.filePath).catch((cause: NodeJS.ErrnoException & { status?: number }) => {
      if (cause.code === "ENOENT" || cause.code === "ENOTDIR" || cause.status === 403 || cause.status === 404 || cause.status === 413) return undefined;
      throw cause;
    });
    items.push({
      name: skill.name, description: skill.description, ...metadata, bundled,
      displayName: displayNames.get(skill.name) ?? metadata.displayName,
      userSelectable: bundled ? canUninstall : metadata.userSelectable,
      canUninstall,
      installedAt: bundled ? 0 : await u.skillFile.readInstallTime(skill.filePath),
      ...(cover && { coverRevision: cover.coverRevision, customCover: cover.customCover }),
    });
  }
  items.sort((left, right) => Number(left.bundled) - Number(right.bundled)
    || right.installedAt - left.installedAt
    || left.name.localeCompare(right.name));
  res.set("X-Toonflow-Can-Manage", u.workspace.isLocalWorkspaceRequest(req) ? "true" : "false");
  res.json(success(items.map(({ installedAt, ...item }) => item)));
});
