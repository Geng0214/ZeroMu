import type { InternalAxiosRequestConfig } from "axios";
import { activeBrowserFolder, listLocalFiles, localDigest, localPath, mkdirLocal, readBrowserFile, readLocalJson, removeLocal, renameLocal, storageError, writeLocalFile, writeLocalJson } from "./browserStorage";

type Metadata = { title: string; description: string; category: string; tags: string[]; source: string };
type AssetEntry = { name: string; path: string; type: "file" | "directory"; children?: AssetEntry[]; size?: number; content?: string; revision?: string; modifiedAt?: string; metadata?: Metadata };
const library = "assets/library";
const metadataFile = "data/assetMetadata.json";
const textExtensions = /\.(txt|md|markdown|csv|json)$/i;
const keyOf = (path: string) => /Windows/i.test(navigator.userAgent) ? path.toLowerCase() : path;
const pathInLibrary = (directory: string, value: unknown) => {
  if (typeof value !== "string" || !value) throw storageError(400, "请选择素材文件");
  return library + "/" + localPath(directory, value).slice(directory.length + 1);
};

async function readMetadata(directory: string) {
  try {
    const { value, hash } = await readLocalJson<Record<string, Metadata>>(directory, metadataFile);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw storageError(422, "素材资料格式无效");
    return { data: Object.assign(Object.create(null) as Record<string, Metadata>, value), hash };
  } catch (error) {
    if ((error as { status?: number }).status !== 404) throw error;
    return { data: Object.create(null) as Record<string, Metadata>, hash: undefined };
  }
}

async function assetDetails(directory: string, path: string, metadata?: Metadata) {
  const blob = await readBrowserFile(directory, path);
  const content = textExtensions.test(path) && blob.size <= 262144 ? await blob.text() : undefined;
  const revision = await localDigest(new Blob([JSON.stringify([blob.size, blob.lastModified, content, metadata])]));
  return { blob, content, size: blob.size, modifiedAt: new Date(blob.lastModified).toISOString(), revision };
}

async function listEntries(directory: string, root: string, metadata: Record<string, Metadata>): Promise<AssetEntry[]> {
  return Promise.all((await listLocalFiles(directory, root)).map(async item => {
    const path = item.path.slice(library.length + 1);
    if (item.type === "directory") return { ...item, path, children: await listEntries(directory, item.path, metadata) };
    const meta = metadata[keyOf(path)];
    const { content, size, modifiedAt, revision } = await assetDetails(directory, item.path, meta);
    return { ...item, path, metadata: meta, content, size, modifiedAt, revision };
  }));
}

function field(value: unknown, max: number, required = false) {
  if (typeof value !== "string" || value.length > max || required && !value.trim()) throw storageError(400, "素材资料格式无效");
  return value.trim();
}
function tagsOf(value: unknown) {
  if (!Array.isArray(value) || value.length > 30) throw storageError(400, "素材最多支持 30 个标签");
  return [...new Set(value.map(tag => field(tag, 50, true)))];
}

async function saveMetadata(directory: string, update: (data: Record<string, Metadata>) => Promise<void> | void) {
  const current = await readMetadata(directory);
  await update(current.data);
  await writeLocalJson(directory, metadataFile, current.data, !current.hash, current.hash);
}

export async function browserAssets(url: URL, config: InternalAxiosRequestConfig, body: Record<string, unknown>) {
  const action = url.pathname.split("/").at(-1);
  const method = config.method?.toUpperCase();
  const requestedDirectory = body.directory ?? url.searchParams.get("directory");
  const directory = typeof requestedDirectory === "string" && requestedDirectory ? requestedDirectory : await activeBrowserFolder();
  if (action === "list" && method === "GET") {
    if (!directory) return { directory: "", entries: [] };
    return { directory, entries: await listEntries(directory, library, (await readMetadata(directory)).data) };
  }
  if (!directory) throw storageError(403, "请先选择本地文件夹");
  const requestedPath = body.path ?? url.searchParams.get("path");
  if (action === "organize" && method === "POST") {
    const paths = body.paths;
    if (!Array.isArray(paths) || !paths.length || paths.length > 500) throw storageError(400, "请选择需要整理的素材");
    const category = body.category === undefined ? undefined : field(body.category, 100);
    const tags = body.tags === undefined ? undefined : tagsOf(body.tags);
    if (category === undefined && !tags) throw storageError(400, "请选择分类或标签");
    await navigator.locks.request("zeroMuAssets:" + directory, () => saveMetadata(directory, async data => {
      for (const item of new Set(paths)) {
        const fullPath = pathInLibrary(directory, item);
        const path = fullPath.slice(library.length + 1);
        const blob = await readBrowserFile(directory, fullPath);
        const current = data[keyOf(path)] ?? { title: blob.name, description: "", category: path.split("/").slice(0, -1).join("/"), tags: [], source: "" };
        const nextTags = tags === undefined ? current.tags : body.tagMode === "remove" ? current.tags.filter(tag => !tags.includes(tag)) : [...new Set([...current.tags, ...tags])];
        if (nextTags.length > 30) throw storageError(400, "素材最多支持 30 个标签");
        data[keyOf(path)] = { ...current, category: category ?? current.category, tags: nextTags };
      }
    }));
    return { count: new Set(paths).size };
  }
  const path = pathInLibrary(directory, requestedPath);
  const assetKey = keyOf(path.slice(library.length + 1));
  return navigator.locks.request("zeroMuAssets:" + directory, async () => {
    if (action === "save" && method === "PUT") {
      const value = config.data;
      if (!(value instanceof Blob || value instanceof ArrayBuffer || typeof value === "string")) throw storageError(400, "请选择有效的素材文件");
      await writeLocalFile(directory, path, value instanceof Blob ? value : new Blob([value]), true);
    } else if (action === "mkdir" && method === "POST") {
      await mkdirLocal(directory, path);
    } else if (action === "metadata" && method === "POST") {
      const next = { title: field(body.title, 200, true), description: field(body.description, 4000), category: field(body.category, 100), tags: tagsOf(body.tags), source: field(body.source, 1000) };
      await saveMetadata(directory, async data => {
        const item = await assetDetails(directory, path, data[assetKey]);
        if (body.revision === undefined ? !!data[assetKey] || body.content !== undefined : item.revision !== body.revision) throw storageError(409, "素材已修改，请刷新后重新编辑");
        if (body.content !== undefined) {
          if (!textExtensions.test(path) || typeof body.content !== "string" || body.content.length > 262144) throw storageError(400, "此素材不支持文本编辑");
          await writeLocalFile(directory, path, new Blob([body.content]), false, await localDigest(item.blob));
        }
        data[assetKey] = next;
      });
    } else if ((action === "rename" && method === "POST") || (action === "remove" && method === "DELETE")) {
      const target = action === "rename" ? pathInLibrary(directory, body.target) : undefined;
      const targetKey = target && keyOf(target.slice(library.length + 1));
      await saveMetadata(directory, async data => {
        if (target) await renameLocal(directory, path, target); else await removeLocal(directory, path, false);
        for (const key of Object.keys(data)) {
          if (key !== assetKey && !key.startsWith(assetKey + "/")) continue;
          const metadata = data[key]!;
          delete data[key];
          if (targetKey) data[targetKey + key.slice(assetKey.length)] = metadata;
        }
      });
    } else throw storageError(404, "找不到素材库操作");
    return null;
  });
}

export async function browserAssetSource(url: URL) {
  const directory = url.searchParams.get("directory") || await activeBrowserFolder();
  if (!directory) throw storageError(403, "请先选择本地文件夹");
  return { directory, path: pathInLibrary(directory, url.searchParams.get("path")) };
}
