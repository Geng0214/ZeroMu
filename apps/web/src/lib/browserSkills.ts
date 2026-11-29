import { parse } from "yaml";
import { activeBrowserFolder, createLocalDirectories, listLocalFiles, localPath, readBrowserFile, removeLocal, storageError, writeLocalFile } from "./browserStorage";

const shipped = import.meta.glob<string>("../../../../packages/skills/*/SKILL.md", { eager: true, query: "?raw", import: "default" });
const covers = import.meta.glob<string>("../../../../packages/skills/*/assets/cover.webp", { eager: true, query: "?url", import: "default" });
const root = "data/skills";
const nameRule = /^[a-zA-Z\d][a-zA-Z\d_-]{0,79}$/;
const fileLimit = 1024 * 1024;

type Skill = { name: string; description: string; displayName: string; version: string; userSelectable: boolean; bundled: boolean; builtIn: boolean; canUninstall: boolean; coverUrl?: string; mainPath: string; source: string; folder?: string };

function parseSkill(source: string, mainPath: string, folder?: string): Skill {
  const frontmatter = source.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!frontmatter) throw storageError(422, "技能需要包含名称和说明");
  const value = parse(frontmatter[1]!, { maxAliasCount: 0 }) as { name?: unknown; description?: unknown; metadata?: Record<string, unknown> } | null;
  const { name, description } = value ?? {};
  if (typeof name !== "string" || !nameRule.test(name) || typeof description !== "string" || !description.trim()) {
    throw storageError(422, "技能名称或说明无效");
  }
  const metadata = value?.metadata;
  const displayName = typeof metadata?.displayName === "string" ? metadata.displayName.trim() || name : name;
  const bundled = !folder;
  return { name, description, displayName, version: typeof metadata?.version === "string" ? metadata.version : "",
    userSelectable: !bundled || metadata?.userSelectable === true, bundled, builtIn: bundled, canUninstall: !bundled, mainPath, folder, source };
}

const bundledSkills: Skill[] = Object.entries(shipped).map(([path, source]) => {
  const item = parseSkill(source, "SKILL.md");
  return { ...item, coverUrl: covers[path.replace(/SKILL\.md$/, "assets/cover.webp")] };
});

async function readText(directory: string, path: string) {
  const file = await readBrowserFile(directory, path);
  if (file.size > fileLimit) throw storageError(413, "技能文本最多 1 MB");
  return file.text();
}

async function localSkill(directory: string, folder: string) {
  const entries = await listLocalFiles(directory, folder);
  const main = entries.find(entry => entry.type === "file" && /^skill\.md$/i.test(entry.name));
  if (!main) return;
  const item = parseSkill(await readText(directory, main.path), main.name, folder);
  // 桌面内置的工作流和画布手册仅作内部上下文，保留原列表可见性。
  if (bundledSkills.some(skill => skill.name === item.name && !skill.userSelectable)) return;
  return item;
}

async function installedSkills(directory?: string) {
  const all = new Map(bundledSkills.map(skill => [skill.name, skill]));
  if (directory) {
    const entries = await listLocalFiles(directory, root);
    for (const item of entries) {
      if (item.type !== "directory") continue;
      try {
        const skill = await localSkill(directory, item.path);
        if (skill) all.set(skill.name, { ...skill, coverUrl: all.get(skill.name)?.coverUrl });
      } catch (error) {
        if (![404, 413, 422].includes((error as { status?: number }).status ?? 0) && !(error instanceof Error && error.name === "YAMLParseError")) throw error;
      }
    }
  }
  return all;
}

export async function browserSkillList(directory?: string) {
  return [...(await installedSkills(directory)).values()].filter(item => item.userSelectable)
    .map(({ source: _source, folder: _folder, mainPath: _mainPath, ...skill }) => skill);
}

async function skillByName(directory: string | undefined, name: unknown) {
  if (typeof name !== "string" || !nameRule.test(name)) throw storageError(400, "技能名称无效");
  const skill = (await installedSkills(directory)).get(name);
  if (!skill?.userSelectable) throw storageError(404, "未找到该技能");
  return skill;
}

export async function browserSkillPrompt(directory: string, prompt: string) {
  const command = prompt.match(/^\s*\/skill:([a-zA-Z\d_-]+)(?:\s|$)/);
  if (!command) return;
  const skill = await skillByName(directory, command[1]);
  return skill.source.split(/\r?\n---(?:\r?\n|$)/, 2).at(-1)?.trim().slice(0, 3200);
}

async function listText(directory: string, folder: string, base: string): Promise<string[]> {
  const entries = await listLocalFiles(directory, folder);
  return (await Promise.all(entries.map(async entry => entry.type === "directory" ? listText(directory, entry.path, base)
    : /\.(md|txt|json|yaml|yml|csv)$/i.test(entry.name) ? [entry.path.slice(base.length + 1)] : []))).flat();
}

export async function browserSkillAction(url: URL, method: string, body: Record<string, unknown>) {
  const directory = await activeBrowserFolder();
  const action = url.pathname.split("/").at(-1);
  if (action === "install" && method === "POST") {
    if (!directory) throw storageError(403, "请先选择本地文件夹");
    if (typeof body.fileName !== "string" || !/\.md$/i.test(body.fileName) || typeof body.base64 !== "string" || body.base64.length > Math.ceil(fileLimit / 3) * 4) {
      throw storageError(400, "请选择不超过 1 MB 的 Markdown 技能");
    }
    const bytes = Uint8Array.fromBase64(body.base64);
    const source = new TextDecoder().decode(bytes);
    const skill = parseSkill(source, "skill.md");
    if ((await installedSkills(directory)).has(skill.name)) throw storageError(409, "已有同名技能，请用查看 / 编辑修改");
    const folder = root + "/" + skill.name;
    await createLocalDirectories(directory, [folder]);
    await writeLocalFile(directory, folder + "/skill.md", new Blob([source]), true);
    return { name: skill.name };
  }
  const skill = await skillByName(directory, body.name ?? url.searchParams.get("name"));
  const relative = body.path ?? url.searchParams.get("path") ?? skill.mainPath;
  if (typeof relative !== "string") throw storageError(400, "技能文件无效");
  if (action === "list" && method === "GET") return { mainPath: skill.mainPath, files: directory && skill.folder ? await listText(directory, skill.folder, skill.folder) : [skill.mainPath] };
  if (!skill.folder || !directory) {
    if (action === "read" && method === "GET" && relative === skill.mainPath) return { content: skill.source };
    throw storageError(403, "内置技能只读");
  }
  const path = skill.folder + "/" + localPath(directory, relative).slice(directory.length + 1);
  if (action === "read" && method === "GET") return { content: await readText(directory, path) };
  if (action === "save" && method === "PUT") {
    if (typeof body.content !== "string" || new Blob([body.content]).size > fileLimit) throw storageError(400, "技能文本最多 1 MB");
    if (relative === skill.mainPath && parseSkill(body.content, skill.mainPath).name !== skill.name) throw storageError(400, "不能修改技能标识");
    await readBrowserFile(directory, path);
    await writeLocalFile(directory, path, new Blob([body.content]));
    return null;
  }
  if (action === "uninstall" && method === "DELETE") { await removeLocal(directory, skill.folder, true); return null; }
  throw storageError(404, "找不到技能操作");
}
