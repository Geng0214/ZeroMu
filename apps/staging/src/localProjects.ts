import { canvasSchema, maxUploadBytes, mediaType, normalizeAssetPath, normalNodeData } from "./pilotCanvas";
import type { CanvasAsset, CanvasDocument, CanvasView, JobView } from "./pilotCanvas";

export type LocalJob = JobView & { secret: string; frameId?: string; submitted: boolean; received?: boolean };
export type LocalAsset = CanvasAsset & { size: number };
export type LocalProject = {
  id: string; name: string; revision: number; canvas: CanvasView; assets: LocalAsset[]; jobs: LocalJob[];
};
type StoredAsset = { project: string; id: string; blob: Blob };
export const maxProjectMediaBytes = 100 * 1024 * 1024;
export const maxImportBytes = 160 * 1024 * 1024;
const assetLimit = 150;

function valueOf<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function openLocalProjects() {
  const request = indexedDB.open("zeroMuLocal", 1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore("projects", { keyPath: "id" });
    request.result.createObjectStore("assets", { keyPath: ["project", "id"] }).createIndex("project", "project");
  };
  const db = await valueOf(request);
  db.onversionchange = () => db.close();

  async function write<T>(action: (projects: IDBObjectStore, assets: IDBObjectStore) => Promise<T> | T) {
    const transaction = db.transaction(["projects", "assets"], "readwrite");
    const done = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error("浏览器取消了本地保存"));
    });
    // 事务可能先因空间不足中止，马上注册拒绝监听，稍后保留真实错误。
    void done.catch(() => {});
    try {
      const result = await action(transaction.objectStore("projects"), transaction.objectStore("assets"));
      await done;
      return result;
    } catch (error) {
      try { transaction.abort(); } catch { /* 事务已关闭 */ }
      if (error instanceof DOMException && error.name === "QuotaExceededError") throw new Error("浏览器本地空间不足。请先导出画布备份，再腾出空间。");
      throw error;
    }
  }

  const byId = (id: string) => valueOf<LocalProject | undefined>(db.transaction("projects").objectStore("projects").get(id));
  const blob = async (project: string, id: string) => {
    const stored: StoredAsset | undefined = await valueOf(db.transaction("assets").objectStore("assets").get([project, id]));
    if (!stored) throw new Error("找不到本地素材");
    return stored.blob;
  };

  const update = (id: string, action: (project: LocalProject, add: (asset: LocalAsset, blob: Blob) => void) => void) =>
    write(async (projects, assets) => {
      const project: LocalProject | undefined = await valueOf(projects.get(id));
      if (!project) throw new Error("找不到本地画布");
      action(project, (asset, blob) => {
        if (project.assets.length >= assetLimit || project.assets.reduce((sum, item) => sum + item.size, 0) + blob.size > maxProjectMediaBytes) {
          throw new Error("每张画布最多保存 150 份、共 100 MB 素材");
        }
        project.assets.push(asset);
        assets.add({ project: id, id: asset.id, blob } satisfies StoredAsset);
      });
      projects.put(project);
      return project;
    });

  async function create(name: string, canvas: CanvasDocument, generatedPaths: string[] = []) {
    const id = crypto.randomUUID();
    const { bundledAssets, toonflowCanvas, nodes, edges, viewport } = canvas;
    const assets: LocalAsset[] = [];
    const blobs: StoredAsset[] = [];
    let total = 0;
    const byPath = new Map<string, Blob>();
    for (const item of bundledAssets ?? []) {
      if (item.base64.length > Math.ceil(maxUploadBytes / 3) * 4) throw new Error("单份导入素材最多 24 MB");
      const bytes = Uint8Array.from(atob(item.base64), character => character.charCodeAt(0));
      total += bytes.length;
      if (bytes.length > maxUploadBytes || total > maxProjectMediaBytes) throw new Error("导入素材超过大小限制");
      const path = normalizeAssetPath(item.path);
      const mime = mediaType(bytes) ?? "application/octet-stream";
      const assetId = crypto.randomUUID();
      const blob = new Blob([bytes], { type: mime });
      assets.push({ id: assetId, path, mime, size: blob.size, generated: generatedPaths.includes(path) });
      blobs.push({ project: id, id: assetId, blob });
      byPath.set(path, blob);
    }
    for (const node of nodes) {
      const data = normalNodeData(node.data);
      delete data.stagingAssetId;
      if (node.type === "remote-textNode" && typeof data.textSnapshot !== "string" && typeof data.textPath === "string" && /\.(md|txt)$/i.test(data.textPath)) {
        const text = byPath.get(normalizeAssetPath(data.textPath));
        if (text && text.size <= 131072) data.textSnapshot = await text.text();
      }
      node.data = data;
    }
    const project: LocalProject = { id, name, revision: 0, canvas: { toonflowCanvas, nodes, edges, viewport }, assets, jobs: [] };
    return write((projects, store) => {
      projects.add(project);
      for (const item of blobs) store.add(item);
      return project;
    });
  }

  function remove(id: string) {
    return write(async (projects, assets) => {
      const keys = await valueOf(assets.index("project").getAllKeys(id));
      for (const key of keys) assets.delete(key);
      projects.delete(id);
    });
  }

  const list = () => valueOf<LocalProject[]>(db.transaction("projects").objectStore("projects").getAll());
  return { byId, blob, update, create, remove, list, close: () => db.close() };
}

export function toBase64(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1]!);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export async function importLocalCanvas(file: File) {
  if (file.size > maxImportBytes) throw new Error("项目文件超过 160 MB");
  let raw: unknown;
  try { raw = JSON.parse((await file.text()).replace(/^\uFEFF/, "")); }
  catch { throw new Error("文件不是有效的画布 JSON"); }
  const parsed = canvasSchema.safeParse(raw);
  if (!parsed.success) throw new Error(parsed.error.issues.find(issue => issue.code === "custom" && !issue.path.length)?.message || "文件不是有效的零幕画布");
  const data = normalNodeData(raw);
  return {
    canvas: parsed.data,
    name: (typeof data.projectName === "string" ? data.projectName : file.name.replace(/\.json$/i, "")).trim().slice(0, 120) || "导入画布",
    generatedPaths: Array.isArray(data.generatedAssetPaths)
      ? data.generatedAssetPaths.slice(0, assetLimit).filter((value): value is string => typeof value === "string") : [],
  };
}

export async function exportLocalCanvas(store: Awaited<ReturnType<typeof openLocalProjects>>, project: LocalProject, canvas = project.canvas, name = project.name) {
  const bundledAssets: NonNullable<CanvasDocument["bundledAssets"]> = [];
  for (const asset of project.assets) {
    bundledAssets.push({ path: asset.path, base64: await toBase64(await store.blob(project.id, asset.id)) });
  }
  const serializable = JSON.stringify({ ...canvas, projectName: name, bundledAssets,
    generatedAssetPaths: project.assets.filter(asset => asset.generated).map(asset => asset.path) });
  const url = URL.createObjectURL(new Blob([serializable], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = (name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "").trim() || "零幕画布") + ".json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
