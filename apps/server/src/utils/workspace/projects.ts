import { lstat, mkdir, mkdirSync, open, readFile, readdir, realpath, rm, writeAtomic, withFileAccess } from "@toonflow/file";
import { basename, dirname, isAbsolute, join } from "node:path";
import { z } from "zod";
import conf from "@/utils/conf";
import { projectFileName, readProject } from "@/utils/production/format";
import { projectSchema } from "@/utils/production/schema";
import { projectCanvasFolder, projectLayoutVersion } from "./projectLayout";
import { isWithin } from "./files";

const workspaceFile = "zeromuWorkspace.json";
// 删除项目改为移入工作空间内的回收目录，避免一次误点造成不可恢复的原件丢失。
const workspaceSchema = z.strictObject({ zeromuWorkspace: z.literal(true), schemaVersion: z.literal(1), workspaceId: z.uuid(), name: z.string().min(1), createdAt: z.number(), lastProject: z.string().optional() });
const storedProjectSchema = z.object({ directory: z.string().min(1).max(4096), name: z.string().optional(), projectId: z.string().optional(), lastOpenedAt: z.number().optional(), canvasCount: z.number().optional(), updatedAt: z.number().optional() });
function fail(message: string, status = 400): never { throw Object.assign(new Error(message), { status }); }
async function info(path: string) { return lstat(path).catch((cause: NodeJS.ErrnoException) => { if (cause.code === "ENOENT" || cause.code === "ENOTDIR") return null; throw cause; }); }
async function ensureFolder(path: string) {
  for (let parent = path; ; parent = dirname(parent)) {
    const existing = await info(parent);
    if (existing && (!existing.isDirectory() || existing.isSymbolicLink())) fail("保存路径中包含链接或非文件夹内容，请选择普通文件夹", 409);
    if (parent === dirname(parent)) break;
  }
  await mkdir(path, { recursive: true });
}
export function selectedWorkspace() {
  const directory = conf.get("workspaceDirectory", "") || join(dirname(conf.path), "workspaces");
  mkdirSync(directory, { recursive: true });
  mkdirSync(join(directory, "library"), { recursive: true });
  mkdirSync(join(directory, "promptLibrary"), { recursive: true });
  return directory;
}
async function readWorkspace(directory: string) {
  const path = join(directory, workspaceFile);
  const value = await info(path);
  if (!value?.isFile() || value.isSymbolicLink() || value.size > 65536) fail("工作空间记录无效，请重新选择完整的工作空间", 422);
  try { return workspaceSchema.parse(JSON.parse(await readFile(path, "utf8"))); }
  catch { fail("工作空间记录无法读取，原文件已保留", 422); }
}
async function canvasSummary(directory: string) {
  const folder = projectCanvasFolder(directory);
  const root = folder ? join(directory, folder) : directory;
  const entries = await readdir(root, { withFileTypes: true }).catch((cause: NodeJS.ErrnoException) => { if (cause.code === "ENOENT") return []; throw cause; });
  let count = 0, updatedAt = 0;
  for (const entry of entries) {
    if (!entry.isFile() || !/\.json$/i.test(entry.name)) continue;
    const path = join(root, entry.name), handle = await open(path, "r"), header = Buffer.alloc(512);
    try { await handle.read(header, 0, 512, 0); } finally { await handle.close(); }
    if (!/"toonflowCanvas"\s*:\s*true/.test(header.toString("utf8"))) continue;
    count++; updatedAt = Math.max(updatedAt, (await lstat(path)).mtimeMs);
  }
  return { count, updatedAt };
}
async function projectInfo(directory: string, name?: string) {
  const record = await readProject(directory);
  const summary = await canvasSummary(directory);
  if (!record && !summary.count) fail("所选文件夹里没有零幕画布或制作记录", 422);
  const layout = projectLayoutVersion(directory);
  return {
    directory,
    name: record?.name || name || basename(directory),
    ...(record?.projectId ? { projectId: record.projectId } : {}),
    layout: layout > 0 ? "organized" as const : "legacy" as const,
    lastOpenedAt: Date.now(),
    canvasCount: summary.count,
    updatedAt: Math.max(record?.updatedAt ?? 0, summary.updatedAt),
  };
}
function directoryKey(path: string) {
  const value = path.replaceAll("\\", "/").replace(/\/+$/, "");
  return process.platform === "win32" ? value.toLowerCase() : value;
}
function storedState() {
  const stores = conf.get("settings", {}).stores;
  const raw = stores && typeof stores === "object" ? (stores as Record<string, unknown>)["toonflow.projectList"] : undefined;
  let value: unknown = raw;
  if (typeof raw === "string") { try { value = JSON.parse(raw); } catch { value = undefined; } }
  const schema = z.object({
    project: storedProjectSchema.nullable().optional(),
    projectList: z.array(storedProjectSchema).optional(),
    legacyProjects: z.array(storedProjectSchema).optional(),
  });
  return schema.safeParse(raw === undefined ? {} : value);
}
function localProjectAccess() {
  return ["win32", "darwin"].includes(process.platform) && (process.env.toonflowDesktop === "1" || process.env.NODE_ENV === "dev");
}
async function savedProjects() {
  const parsed = storedState();
  if (!parsed.success) return { candidates: [] as z.infer<typeof storedProjectSchema>[], active: null, issues: ["原工作空间索引无法读取；重新选择文件夹可接入。"] };
  const candidates = [...(parsed.data.projectList ?? []), ...(parsed.data.legacyProjects ?? []), ...(parsed.data.project ? [parsed.data.project] : [])];
  return { candidates, active: parsed.data.project ?? null, issues: [] as string[] };
}
export async function workspaceState(directory = conf.get("workspaceDirectory", "")) {
  const issues: string[] = [];
  let workspace: { directory: string; name: string; workspaceId: string } | null = null;
  let candidates: z.infer<typeof storedProjectSchema>[] = [];
  let active: z.infer<typeof storedProjectSchema> | null = null;
  const saved = await savedProjects();
  issues.push(...saved.issues);
  candidates.push(...saved.candidates);
  active = saved.active;
  if (directory) {
    try {
      const record = await readWorkspace(directory);
      const root = await realpath(directory);
      workspace = { directory: root, name: record.name, workspaceId: record.workspaceId };
      // 一级结构：工作空间根目录就是当前项目容器，不再把子目录当项目列出来。
      await ensureRootProject(root);
      candidates.push({ directory: root, name: record.name });
      active = { directory: root, name: record.name };
    } catch (cause) { issues.push(cause instanceof Error ? cause.message : "旧工作空间读取失败"); }
  }
  const result: Awaited<ReturnType<typeof projectInfo>>[] = [];
  const seen = new Set<string>();
  const allowedRoot = await realpath(join(dirname(conf.path), "workspaces")).catch(() => "");
  for (const candidate of candidates) {
    if (!isAbsolute(candidate.directory) || seen.has(directoryKey(candidate.directory))) continue;
    seen.add(directoryKey(candidate.directory));
    try {
      const value = await info(candidate.directory);
      if (!value?.isDirectory() || value.isSymbolicLink()) continue;
      const actual = await realpath(candidate.directory);
      if (!localProjectAccess() && (!allowedRoot || !isWithin(allowedRoot, actual))) continue;
      const details = await projectInfo(actual, candidate.name);
      result.push({ ...details, lastOpenedAt: candidate.lastOpenedAt ?? 0 });
    } catch (cause) { issues.push((candidate.name || candidate.directory) + "：" + (cause instanceof Error ? cause.message : "工作空间读取失败")); }
  }
  result.sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0) || a.name.localeCompare(b.name, "zh-CN", { numeric: true }));
  const current = active && result.find(item => directoryKey(item.directory) === directoryKey(active!.directory));
  return { workspace, projects: result, project: current ?? null, recoverableProjects: [] as typeof result, issues };
}
// 一级工作空间：根目录本身就是画布与素材的容器，不再建 projects/项目名/ 子层。
// 沿用 newWorkspaceProject 的 layout 2 结构，画布 JSON 平铺在根目录，草稿与历史仍收在 projectData/ 下。
async function ensureRootProject(root: string) {
  if (await info(join(root, projectFileName))) return;
  const initialCanvas = join(root, "无限画布1.json");
  // 同名文件可能是用户自己的内容；已存在就不再创建，否则独占写抛 EEXIST 会让整个选择流程失败。
  const canvasPath = (await canvasSummary(root)).count || await info(initialCanvas) ? "" : initialCanvas;
  const dataDirectory = join(root, "projectData");
  const layoutPath = join(dataDirectory, "layout.json");
  const manifestPath = join(root, projectFileName);
  const layoutExisted = await info(layoutPath);
  const record = projectSchema.parse({
    zeromuProject: true, schemaVersion: 1, projectId: crypto.randomUUID(), name: basename(root), revision: 0,
    createdAt: Date.now(), updatedAt: Date.now(),
    canvases: canvasPath ? [{ canvasId: basename(canvasPath), name: basename(canvasPath).replace(/\.json$/i, "") }] : [],
    sequences: [], shots: [], assets: [], assetVersions: [], candidates: [], adoptionHistory: [], directorBindings: [],
    directorShots: [], edits: [], exports: [], snapshots: [], storyboardDrafts: [],
  });
  let canvasCreated = false, layoutCreated = false, manifestCreated = false;
  try {
    await ensureFolder(dataDirectory);
    if (canvasPath) {
      await writeAtomic(canvasPath, JSON.stringify({ toonflowCanvas: true, nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } }, null, 2), { exclusive: true });
      canvasCreated = true;
    }
    if (!layoutExisted) {
      await writeAtomic(layoutPath, JSON.stringify({ zeromuProjectLayout: 2 }, null, 2), { exclusive: true });
      layoutCreated = true;
    }
    await writeAtomic(manifestPath, JSON.stringify(record, null, 2), { exclusive: true });
    manifestCreated = true;
  } catch (cause) {
    if (manifestCreated) await rm(manifestPath).catch(error => console.warn("工作空间初始化回滚失败", error));
    if (layoutCreated) await rm(layoutPath).catch(error => console.warn("工作空间初始化回滚失败", error));
    if (canvasCreated) await rm(canvasPath).catch(error => console.warn("工作空间初始化回滚失败", error));
    throw cause;
  }
}
export async function selectWorkspace(directory: string) {
  return withFileAccess([join(directory, workspaceFile) + ".mutation"], "write", async () => {
    if (!await info(join(directory, workspaceFile))) {
      for (const name of ["library", "promptLibrary"]) await ensureFolder(join(directory, name));
      await writeAtomic(join(directory, workspaceFile), JSON.stringify({ zeromuWorkspace: true, schemaVersion: 1, workspaceId: crypto.randomUUID(), name: basename(directory), createdAt: Date.now() }, null, 2), { exclusive: true });
    }
    await readWorkspace(directory);
    for (const name of ["library", "promptLibrary"]) await ensureFolder(join(directory, name));
    await ensureRootProject(await realpath(directory));
    conf.set("workspaceDirectory", directory);
    return workspaceState(directory);
  });
}
export async function openWorkspaceProject(directory: string) {
  return projectInfo(await realpath(directory));
}
