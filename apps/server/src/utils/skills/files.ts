import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeAtomic } from "@toonflow/file";
import { file } from "@toonflow/file/bun";
import { loadSkillDirectories } from "@/utils/skills/load";
import { basename, dirname, relative, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import conf from "@/utils/conf";
import { isWithin, lockWorkspaceFiles, writeWorkspaceFile } from "@/utils/workspace/files";
import retiredBundledSkills from "./retiredBundledSkills.json";

export const maxBytes = 20 * 1024 * 1024;
export const maxCoverBytes = 5 * 1024 * 1024;
export { loadSkillDirectories } from "@/utils/skills/load";
// 记录附属文件的手动排序；不改动真实文件名，避免影响 SKILL.md 内部的相对链接。
const orderFileName = ".toonflowOrder.json";
const coverExtensions = new Map([
  ["webp", "webp"], ["png", "png"], ["jpg", "jpeg"], ["jpeg", "jpeg"], ["gif", "gif"],
]);
const coverImageOptions = { maxPixels: 24_000_000 };

export function directory() {
  return resolve(dirname(conf.path), "skills");
}

function uninstalledDirectory() {
  return resolve(dirname(conf.path), "uninstalledSkills");
}

export function readDisplayNames() {
  return new Map(Object.entries(conf.get("skillDisplayNames", {})).filter(([, value]) => typeof value === "string"));
}

async function verifyRoot() {
  const root = directory();
  const rootInfo = await lstat(root);
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
    throw Object.assign(new Error("技能根目录必须是非符号链接目录"), { status: 403 });
  }
  return { root, actualRoot: await realpath(root) };
}

async function verifyChain(actualRoot: string, start: string, target: string, finalKind: "file" | "directory" = "file") {
  let path = start;
  for (const part of relative(start, target).split(sep)) {
    path = resolve(path, part);
    const info = await lstat(path).catch((err: NodeJS.ErrnoException) => {
      throw Object.assign(new Error(err.code === "ENOENT" ? "文件不存在" : "技能路径无效"), { status: err.code === "ENOENT" ? 404 : 403 });
    });
    const isFinal = path === target;
    const expectDirectory = !isFinal || finalKind === "directory";
    if (info.isSymbolicLink() || (expectDirectory ? !info.isDirectory() : !info.isFile()) || !isWithin(actualRoot, await realpath(path))) {
      throw Object.assign(new Error("技能路径不能包含符号链接、特殊文件或越界目录"), { status: 403 });
    }
    if (isFinal && finalKind === "file" && info.size > maxBytes) throw Object.assign(new Error("技能文件不能超过 20 MB"), { status: 413 });
  }
}

async function fileInfo(path: string) {
  return lstat(path).catch((cause: NodeJS.ErrnoException) => { if (cause.code === "ENOENT") return null; throw cause; });
}

export async function readInstallTime(filePath: string) {
  const parent = dirname(filePath);
  // 安装时提交新目录，编辑技能文件和更换封面不会改变该目录的创建时间。
  return (await fileInfo(parent === directory() ? filePath : parent))?.birthtimeMs ?? 0;
}

async function archiveRetiredSkills(root: string, actualRoot: string, bundledNames: Set<string>) {
  // ACT: 仅迁移路径和文件字节均与旧版内置包一致的目录，已有备份也代表用户可以自行恢复。
  const archive = resolve(root, "../retiredSkills");
  for (const [name, digest] of Object.entries(retiredBundledSkills)) {
    if (bundledNames.has(name)) continue;
    const folder = resolve(root, name);
    const info = await fileInfo(folder);
    if (!info?.isDirectory() || info.isSymbolicLink() || !isWithin(actualRoot, await realpath(folder))) continue;
    const target = resolve(archive, name);
    const archiveInfo = await fileInfo(archive);
    if ((archiveInfo && (!archiveInfo.isDirectory() || archiveInfo.isSymbolicLink())) || await fileInfo(target)) continue;
    const entries = await readdir(folder, { recursive: true, withFileTypes: true });
    if (entries.length > 2000 || entries.some(entry => !entry.isDirectory() && !entry.isFile())) continue;
    const paths = entries.map(entry => ({
      path: relative(folder, resolve(entry.parentPath, entry.name)).split(sep).join("/"),
      directory: entry.isDirectory(),
    })).sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
    const contents: [string, string | null][] = [];
    let size = 0;
    for (const { path, directory } of paths) {
      const child = resolve(folder, path);
      if (!isWithin(folder, child)) break;
      const verified = await verifyChain(actualRoot, folder, child, directory ? "directory" : "file").then(() => true, (cause: { status?: number }) => {
        if (cause.status !== 403 && cause.status !== 404 && cause.status !== 413) throw cause;
        return false;
      });
      if (!verified) break;
      const content = directory ? null : await readFile(child);
      size += content?.length ?? 0;
      if (size > maxBytes) break;
      contents.push([path, content && createHash("sha256").update(content).digest("hex")]);
    }
    if (contents.length !== paths.length || createHash("sha256").update(JSON.stringify(contents)).digest("hex") !== digest) continue;
    await mkdir(archive, { recursive: true });
    await verifyChain(await realpath(dirname(root)), dirname(root), archive, "directory");
    if (!await fileInfo(target)) await rename(folder, target);
  }
}

export async function migrateBundledSkills(sourceDirectory: string, updateExisting = true) {
  await mkdir(directory(), { recursive: true });
  const { root, actualRoot } = await verifyRoot();
  const sourceRoot = await realpath(sourceDirectory);
  const release = lockWorkspaceFiles([root]);
  const updated: string[] = []; const preserved: string[] = [];
  try {
    const archive = uninstalledDirectory();
    let uninstalled = new Set<string>();
    if (await fileInfo(archive)) {
      await verifyChain(await realpath(dirname(root)), dirname(root), archive, "directory");
      const entries = await readdir(archive, { withFileTypes: true });
      uninstalled = new Set(entries.filter(entry => entry.isDirectory() || entry.isFile()).map(entry => entry.name));
    }
    // 新增内置包只补齐缺失文件；同名用户内容（包括主文件）保持原样，不依赖初始化标记。
    const sourceEntries = await readdir(sourceDirectory, { withFileTypes: true });
    for (const entry of sourceEntries) {
      if (!entry.isDirectory() || uninstalled.has(entry.name)) continue;
      const sourceFolder = resolve(sourceDirectory, entry.name);
      if (!(await readdir(sourceFolder, { withFileTypes: true })).some(file => file.isFile() && file.name.toLowerCase() === "skill.md")) continue;
      const targetFolder = resolve(root, entry.name);
      async function copyMissing(source: string, target: string) {
        await verifyChain(sourceRoot, sourceDirectory, source, "directory");
        await mkdir(target).catch((cause: NodeJS.ErrnoException) => { if (cause.code !== "EEXIST") throw cause; });
        await verifyChain(actualRoot, root, target, "directory");
        for (const file of await readdir(source, { withFileTypes: true })) {
          const from = resolve(source, file.name), to = resolve(target, file.name);
          if (file.isDirectory()) { await copyMissing(from, to); continue; }
          await verifyChain(sourceRoot, sourceDirectory, from);
          try { await writeWorkspaceFile(to, await readFile(from), true); updated.push(relative(root, to).split(sep).join("/")); }
          catch (cause) {
            if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
            await verifyChain(actualRoot, root, to);
            preserved.push(relative(root, to).split(sep).join("/"));
          }
        }
      }
      await copyMissing(sourceFolder, targetFolder);
    }
    if (!updateExisting) return { updated, preserved };
    await archiveRetiredSkills(root, actualRoot, new Set(sourceEntries.filter(entry => entry.isDirectory()).map(entry => entry.name)));
    // 旧文件仅在摘要匹配时更新；桌面端继续在更新交接完成后执行。
    const migrations = [
      { path: "tigerImageStoryboard/guide.md", previous: ["dd7788dccdda9663094c5434288aa488e2ddc6e499af3bf64cbbccde092c4458"] },
      { path: "workflow/references/generalVideo.md", previous: undefined },
      { path: "workflow/references/canvasExecution.md", previous: ["65371b27b9471310a54ea52c7a5866a2506f1a9ea8189f6cdc213613c4690419"] },
      { path: "workflow/SKILL.md", previous: ["d0da178a330ed546c8ca01660d3de6dc809b29e3026740d797d772711e43b421"] },
      { path: "canvas/SKILL.md", previous: [
        "47cb91f9530fff7225139da34b4c3b44c563a2d080c7b1caa6ae16b15528eb3a",
        "bd430a209ae001d6c913ea4fd82d238b6b1b7088a1d0a5652f3eac56e409eded",
      ] },
      { path: "canvas/references/videoProduction.md", previous: ["6ba15077ed3617ef639f7dfe5fb11160d0c3fb00979b7524c07332f858cd543b"] },
      { path: "storyboard/SKILL.md", previous: ["b2538f1c0504c731eafff42b434ac213d21fe03ac54f80d40a38ced030d44a74", "51e482eee9bc908593cb1d1fd179a80d98d663b44696f3eecf941b9034a6117c"] },
      { path: "tigerImageStoryboard/SKILL.md", previous: ["5a34d3787440d71c8974daf60495273fe2a36e46893115d5eb76a2282c455bbb", "8d2e287982e2a5aa50954bb58899c3127328268a1f3cc0a42dab20e2f3a2fd54"] },
      { path: "h3PromptWriting/SKILL.md", previous: ["354d5f7376e02b77fd110bda790b3b85b6b782621d804fc8f9c3b73449319176", "77d56908cb063d21b0fec095cfc541c16af85f57e435200bcee746749ad9d3c7"] },
    ];
    for (const migration of migrations) {
      if (uninstalled.has(migration.path.split("/", 1)[0]!)) continue;
      const target = resolve(root, migration.path);
      const source = resolve(sourceDirectory, migration.path);
      const sourceInfo = await lstat(source).catch((cause: NodeJS.ErrnoException) => { if (cause.code === "ENOENT") return null; throw cause; });
      if (!sourceInfo?.isFile() || sourceInfo.isSymbolicLink() || sourceInfo.size > maxBytes) continue;
      await verifyChain(sourceRoot, sourceDirectory, source);
      try { await verifyChain(actualRoot, root, dirname(target), "directory"); }
      catch (cause) { if ((cause as { status?: number }).status === 404) continue; throw cause; }
      const info = await lstat(target).catch((cause: NodeJS.ErrnoException) => { if (cause.code === "ENOENT") return null; throw cause; });
      if (info) {
        await verifyChain(actualRoot, root, target);
        const current = await readFile(target, "utf8");
        const digest = createHash("sha256").update(current.replace(/\r\n/g, "\n")).digest("hex");
        if (!migration.previous?.includes(digest)) { preserved.push(migration.path); continue; }
        const content = await readFile(source);
        if (content.toString("utf8") === current) { preserved.push(migration.path); continue; }
        if (await readFile(target, "utf8") !== current) { preserved.push(migration.path); continue; }
        await writeWorkspaceFile(target, content);
      } else {
        if (migration.previous) continue;
        try { await writeWorkspaceFile(target, await readFile(source), true); }
        catch (cause) { if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause; await verifyChain(actualRoot, root, target); preserved.push(migration.path); continue; }
      }
      updated.push(migration.path);
    }
    return { updated, preserved };
  } finally { release(); }
}

// ACT: 安装/导出与编辑器共用段名规则，各自保留路径规范化方式。
export function isSafeSegment(part: string) {
  return !!part && part !== "." && part !== ".."
    && !/[\\/<>:"|?*\x00-\x1f]/.test(part) && !/[. ]$/.test(part)
    && !/^(con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])$/i.test(part.split(".")[0]!.trimEnd());
}

function validatePath(path: string) {
  const parts = path.split(/[\\/]/);
  if (!parts.length || parts.some(part => !isSafeSegment(part))) {
    throw Object.assign(new Error("文件路径无效"), { status: 400 });
  }
  return parts;
}

async function resolveSkill(name: string, filePath?: string) {
  const { root, actualRoot } = await verifyRoot();
  const path = filePath ?? loadSkillDirectories([root]).skills.find(skill => skill.name === name)?.filePath;
  if (!path) throw Object.assign(new Error("技能不存在"), { status: 404 });
  const mainTarget = resolve(path);
  if (mainTarget === root || !isWithin(root, mainTarget)) throw Object.assign(new Error("技能文件超出目录范围"), { status: 403 });
  await verifyChain(actualRoot, root, mainTarget);
  const baseDir = dirname(mainTarget);
  // 仅当技能是 skills 根目录下一级的独占文件夹（安装流程始终如此创建）时，才浏览/编辑该目录内的附属文件；避免暴露根目录或其他技能。
  const isDirectorySkill = basename(mainTarget).toLowerCase() === "skill.md" && dirname(baseDir) === root;
  return { root, actualRoot, mainTarget, baseDir, isDirectorySkill };
}

export async function setDisplayName(name: string, displayName: string) {
  await resolveSkill(name);
  const names = readDisplayNames();
  names.set(name, displayName);
  conf.set("skillDisplayNames", Object.fromEntries(names));
}

async function coverOverridePath(name: string, create = false) {
  const root = dirname(directory());
  const baseDir = resolve(root, "skillCovers");
  if (create) await mkdir(baseDir, { recursive: true });
  if (!await fileInfo(baseDir)) return;
  await verifyChain(await realpath(root), root, baseDir, "directory");
  return resolve(baseDir, `${createHash("sha256").update(name).digest("hex")}.webp`);
}

async function readCoverFile(path: string, actualRoot: string, baseDir: string, format: string, custom: boolean) {
  const info = await fileInfo(path);
  if (!info?.isFile() || info.size < 1 || info.size > maxCoverBytes) return;
  await verifyChain(actualRoot, baseDir, path);
  const bytes = Buffer.from(await file(path).slice(0, maxCoverBytes + 1).arrayBuffer());
  if (bytes.length > maxCoverBytes) return;
  const metadata = await new Bun.Image(bytes, coverImageOptions).metadata().catch(() => null);
  if (metadata?.format !== format) return;
  return { bytes, mimeType: `image/${format}`, coverRevision: createHash("sha256").update(bytes).digest("hex"), customCover: custom };
}

export async function readCover(name: string, filePath?: string) {
  const { actualRoot, baseDir, isDirectorySkill } = await resolveSkill(name, filePath);
  const override = await coverOverridePath(name);
  if (override) {
    const parent = dirname(override);
    const cover = await readCoverFile(override, await realpath(parent), parent, "webp", true);
    if (cover) return cover;
  }
  if (!isDirectorySkill) return;
  const rootEntries = await readdir(baseDir, { withFileTypes: true });
  const assets = rootEntries.find(entry => entry.isDirectory() && entry.name.toLowerCase() === "assets");
  for (const parent of [baseDir, ...(assets ? [resolve(baseDir, assets.name)] : [])]) {
    if (parent !== baseDir) await verifyChain(actualRoot, baseDir, parent, "directory");
    const entries = parent === baseDir ? rootEntries : await readdir(parent, { withFileTypes: true });
    for (const [extension, format] of coverExtensions) {
      const entry = entries.find(entry => entry.isFile() && entry.name.toLowerCase() === `cover.${extension}`);
      if (!entry) continue;
      const cover = await readCoverFile(resolve(parent, entry.name), actualRoot, baseDir, format, false);
      if (cover) return cover;
    }
  }
}

export async function setCover(name: string, data: Buffer | null) {
  await resolveSkill(name);
  let bytes: Buffer | null = null;
  if (data) {
    if (data.length > maxCoverBytes) throw Object.assign(new Error("技能封面不能超过 5 MB"), { status: 413 });
    try {
      const image = new Bun.Image(data, coverImageOptions);
      if ([...coverExtensions.values()].includes((await image.metadata()).format)) {
        bytes = await image.resize(1024, 1024, { fit: "inside", withoutEnlargement: true }).webp({ quality: 88 }).buffer();
      }
    } catch (cause) {
      if (!String((cause as NodeJS.ErrnoException).code).startsWith("ERR_IMAGE_")) throw cause;
    }
    if (!bytes) throw Object.assign(new Error("请选择有效的 PNG、JPEG、WebP 或 GIF 图片"), { status: 400 });
  }
  const target = await coverOverridePath(name, bytes !== null);
  if (!target) return;
  if (await fileInfo(target)) await verifyChain(await realpath(dirname(target)), dirname(target), target);
  if (bytes) await writeAtomic(target, bytes);
  else await rm(target, { force: true });
}

export async function uninstall(name: string, bundled: boolean) {
  const { root, mainTarget, baseDir, isDirectorySkill } = await resolveSkill(name);
  if (isDirectorySkill) {
    const entries = await readdir(baseDir, { recursive: true, withFileTypes: true });
    if (entries.some(entry => entry.name.toLowerCase() === "skill.md" && resolve(entry.parentPath, entry.name) !== mainTarget)) {
      throw Object.assign(new Error("目录中包含其他技能，不能整体卸载"), { status: 409 });
    }
  }
  // ACT: 非标准目录布局仅删除主文件，保留可能与其他技能共享的目录。
  const target = isDirectorySkill ? baseDir : mainTarget;
  let archiveTarget: string | undefined;
  if (bundled) {
    if (!isSafeSegment(name)) throw Object.assign(new Error("技能标识无效"), { status: 400 });
    const archive = uninstalledDirectory();
    await mkdir(archive, { recursive: true });
    await verifyChain(await realpath(dirname(root)), dirname(root), archive, "directory");
    const path = resolve(archive, name);
    const archived = await fileInfo(path);
    if (archived && !archived.isFile() && !archived.isDirectory()) throw Object.assign(new Error("内置技能卸载记录路径无效"), { status: 403 });
    if (!archived) archiveTarget = path;
  }
  // 第一次卸载内置技能时，同盘移动同时保存文件和阻止启动时重新补齐。
  const removeSkill = () => archiveTarget ? rename(target, archiveTarget) : rm(target, { recursive: isDirectorySkill });
  const override = await coverOverridePath(name);
  if (!override || !await fileInfo(override)) {
    await removeSkill();
    return;
  }
  const parent = dirname(override);
  await verifyChain(await realpath(parent), parent, override);
  const temporary = await mkdtemp(resolve(parent, "removedCover"));
  const backup = resolve(temporary, "cover.webp");
  let preserved = false;
  try {
    await rename(override, backup);
    try { await removeSkill(); }
    catch (cause) {
      try { await rename(backup, override); }
      catch (restoreError) {
        preserved = true;
        throw new AggregateError([cause, restoreError], `技能卸载失败，手动封面备份保留在 ${backup}`);
      }
      throw cause;
    }
  } finally {
    if (!preserved) {
      await rm(temporary, { recursive: true, force: true }).catch(cause => console.warn(`技能封面备份目录清理失败：${temporary}`, cause));
    }
  }
}

export async function locate(name: string, path?: string) {
  const { actualRoot, mainTarget, baseDir, isDirectorySkill } = await resolveSkill(name);
  if (!path) return { target: mainTarget, isMain: true };
  if (!isDirectorySkill) throw Object.assign(new Error("该技能没有可编辑的附属文件"), { status: 400 });
  const parts = validatePath(path);
  if (parts.length === 1 && parts[0]!.toLowerCase() === orderFileName.toLowerCase()) {
    throw Object.assign(new Error("该文件由系统管理，不能直接编辑"), { status: 403 });
  }
  const target = resolve(baseDir, path);
  if (!isWithin(baseDir, target)) throw Object.assign(new Error("文件路径超出技能目录"), { status: 403 });
  await verifyChain(actualRoot, baseDir, target);
  return { target, isMain: target === mainTarget };
}

// 供新增文件与移动的目标路径复用：父目录须已存在，目标本身不能已存在。
export async function resolveNewFile(name: string, path: string) {
  const { actualRoot, baseDir, isDirectorySkill } = await resolveSkill(name);
  if (!isDirectorySkill) throw Object.assign(new Error("该技能没有可编辑的附属文件"), { status: 400 });
  const parts = validatePath(path);
  const leaf = parts.at(-1)!.toLowerCase();
  if (leaf === "skill.md" || leaf === orderFileName.toLowerCase()) {
    throw Object.assign(new Error("不能创建或移动为该保留文件名"), { status: 400 });
  }
  const target = resolve(baseDir, path);
  if (!isWithin(baseDir, target)) throw Object.assign(new Error("文件路径超出技能目录"), { status: 403 });
  const parent = dirname(target);
  if (parent !== baseDir) await verifyChain(actualRoot, baseDir, parent, "directory");
  const exists = await lstat(target).catch((err: NodeJS.ErrnoException) => { if (err.code === "ENOENT") return null; throw err; });
  if (exists) throw Object.assign(new Error("已存在同名文件或目录"), { status: 409 });
  return target;
}

export async function move(name: string, sourcePath: string, targetPath: string) {
  const { target: source, isMain } = await locate(name, sourcePath);
  if (isMain) throw Object.assign(new Error("不能移动主文件"), { status: 400 });
  const target = await resolveNewFile(name, targetPath);
  return { source, target };
}

async function readOrder(baseDir: string) {
  try {
    const parsed: unknown = JSON.parse(await readFile(resolve(baseDir, orderFileName), "utf8"));
    return Array.isArray(parsed) && parsed.every(item => typeof item === "string") ? parsed : [];
  } catch { return []; }
}

export async function list(name: string) {
  const { root, actualRoot, mainTarget, baseDir, isDirectorySkill } = await resolveSkill(name);
  const mainPath = relative(root, mainTarget).split(sep).join("/");
  if (!isDirectorySkill) return { mainPath, files: [mainPath] };
  const files: string[] = [];
  async function walk(dir: string, prefix: string) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || (!prefix && entry.name === orderFileName)) continue;
      if (files.length >= 2000) throw Object.assign(new Error("技能文件过多，无法列出"), { status: 413 });
      const entryPath = resolve(dir, entry.name);
      const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (isWithin(actualRoot, await realpath(entryPath))) await walk(entryPath, relPath);
      } else if (entry.isFile() && isWithin(actualRoot, await realpath(entryPath))) {
        files.push(relPath);
      }
    }
  }
  await walk(baseDir, "");
  const known = new Set(files);
  const manifest = basename(mainTarget);
  const order = (await readOrder(baseDir)).filter(path => path !== manifest && known.has(path));
  const ordered = new Set(order);
  const remaining = files.filter(path => path !== manifest && !ordered.has(path)).sort((left, right) => left.localeCompare(right));
  return { mainPath: manifest, files: [manifest, ...order, ...remaining] };
}

export async function saveOrder(name: string, order: string[]) {
  const { baseDir, isDirectorySkill } = await resolveSkill(name);
  if (!isDirectorySkill) throw Object.assign(new Error("该技能没有可编辑的附属文件"), { status: 400 });
  if (new Set(order).size !== order.length) throw Object.assign(new Error("顺序列表包含重复路径"), { status: 400 });
  const { files } = await list(name);
  const known = new Set(files);
  if (order.some(path => path.toLowerCase() === "skill.md" || !known.has(path))) {
    throw Object.assign(new Error("顺序列表包含无效或不存在的文件"), { status: 400 });
  }
  await writeWorkspaceFile(resolve(baseDir, orderFileName), JSON.stringify(order));
}
