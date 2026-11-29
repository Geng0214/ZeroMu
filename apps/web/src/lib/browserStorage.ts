type FolderHandle = FileSystemDirectoryHandle & {
  queryPermission(options: { mode: "readwrite" }): Promise<PermissionState>;
};
type FolderEntry = { directory: string; handle: FolderHandle };
type FolderState = { active?: string; folders: FolderEntry[] };
const filesystem = window as Window & {
  showDirectoryPicker?: (options: { id: string; mode: "readwrite"; startIn: "desktop" }) => Promise<FolderHandle>;
};
const settingsKey = "zeroMuBrowserPreferences";
const permission = { mode: "readwrite" } as const;
const folderPrefix = "/本地文件夹/";
const maximumFileSize = 100 * 1024 * 1024;

const resultOf = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
let connection: Promise<IDBDatabase> | undefined;
function database() {
  if (!connection) {
    const request = indexedDB.open("zeroMuFolderAccess", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("permissions");
    connection = resultOf(request).catch(error => { connection = undefined; throw error; });
  }
  return connection;
}

async function folderState(): Promise<FolderState> {
  const db = await database();
  return await resultOf(db.transaction("permissions").objectStore("permissions").get("folders")) ?? { folders: [] };
}

async function storeFolderState(state: FolderState) {
  const db = await database();
  const transaction = db.transaction("permissions", "readwrite");
  await new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
    transaction.objectStore("permissions").put(state, "folders");
  });
}

export const browserPreferences = {
  read: () => JSON.parse(localStorage.getItem(settingsKey) ?? "{}") as Record<string, unknown>,
  write: (value: unknown) => localStorage.setItem(settingsKey, JSON.stringify(value)),
};

const openedFolders = new Map<string, FolderHandle>();
export async function activeBrowserFolder() {
  const state = await folderState();
  const entry = state.folders.find(item => item.directory === state.active);
  if (!entry) return;
  const handle = openedFolders.get(entry.directory) ?? entry.handle;
  if (await handle.queryPermission(permission) !== "granted") return;
  try {
    await handle.values().next();
    return entry.directory;
  } catch (error) {
    if (error instanceof DOMException && ["NotFoundError", "NotAllowedError"].includes(error.name)) return;
    throw error;
  }
}

export async function pickBrowserFolder() {
  if (!filesystem.showDirectoryPicker) throw storageError(400, "此浏览器无法直接保存到文件夹，请使用桌面版 Chrome 或 Edge");
  let handle: FolderHandle;
  try {
    handle = await filesystem.showDirectoryPicker({ id: "zeroMuWorkspace", mode: "readwrite", startIn: "desktop" });
  } catch (error) {
    if (error instanceof DOMException && ["AbortError", "NotAllowedError"].includes(error.name)) {
      throw storageError(403, "文件夹尚未连接。请选中文件夹，再在浏览器的授权提示中点「允许」。");
    }
    if (error instanceof DOMException && error.name === "SecurityError") {
      throw storageError(403, "浏览器未打开文件夹选择器。请在 Chrome 或 Edge 的普通网页标签里打开零幕，再点击选择。");
    }
    throw error;
  }
  if (await handle.queryPermission(permission) !== "granted") {
    throw storageError(403, "已选中「" + handle.name + "」，但是浏览器还没有允许写入，请重新选择并允许修改该文件夹。");
  }
  return navigator.locks.request("zeroMuFolderPermissions", async () => {
    const state = await folderState();
    for (const item of state.folders) {
      if (await item.handle.isSameEntry(handle)) {
        const folders = state.folders.map(entry => entry === item ? { ...entry, handle } : entry);
        await storeFolderState({ ...state, folders });
        openedFolders.set(item.directory, handle);
        return item.directory;
      }
    }
    const directory = folderPrefix + crypto.randomUUID() + "/" + handle.name;
    await storeFolderState({ ...state, folders: [...state.folders, { directory, handle }] });
    openedFolders.set(directory, handle);
    return directory;
  });
}

export function activateBrowserFolder(directory: string) {
  return navigator.locks.request("zeroMuFolderPermissions", async () => {
    const state = await folderState();
    if (!state.folders.some(item => item.directory === directory)) throw storageError(403, "请先在浏览器中授权此文件夹");
    if (state.active !== directory) await storeFolderState({ ...state, active: directory });
  });
}

export function storageError(status: number, message: string, code?: string) {
  return Object.assign(new Error(message), { status, code });
}

function normalizeError(error: unknown): never {
  if (error instanceof DOMException) {
    if (error.name === "NotFoundError") throw storageError(404, "找不到本地文件或文件夹", "ENOENT");
    if (error.name === "NotAllowedError" || error.name === "SecurityError") throw storageError(403, "请重新授权零幕访问此文件夹");
    if (error.name === "QuotaExceededError") throw storageError(507, "本地磁盘空间不足");
    if (error.name === "InvalidModificationError") throw storageError(409, "文件夹不为空，无法移除", "ENOTEMPTY");
    if (error.name === "TypeMismatchError") throw storageError(409, "同名位置已有不同类型的文件", "EEXIST");
  }
  throw error;
}

function partsOf(path: string) {
  if (!path) return [];
  const parts = path.replaceAll("\\", "/").split("/");
  if (parts.some(part => !part || part === "." || part === ".." || /[\\/:*?"<>|\u0000-\u001f]/.test(part))) {
    throw storageError(400, "文件路径必须是当前文件夹内的有效相对路径");
  }
  return parts;
}

export function localPath(directory: string, relative = "") {
  if (!directory.startsWith(folderPrefix) || partsOf(directory.slice(folderPrefix.length)).length !== 2) {
    throw storageError(400, "请先选择本地文件夹");
  }
  return [directory, ...partsOf(relative)].join("/");
}

async function rootFor(directory: string) {
  localPath(directory);
  const handle = openedFolders.get(directory) ?? (await folderState()).folders.find(item => item.directory === directory)?.handle;
  if (!handle || await handle.queryPermission(permission) !== "granted") throw storageError(403, "请重新选择文件夹，并在浏览器提示中允许零幕修改文件。");
  return handle;
}

async function descend(root: FileSystemDirectoryHandle, parts: string[], create = false) {
  let current = root;
  for (const part of parts) current = await current.getDirectoryHandle(part, { create });
  return current;
}

async function parentOf(directory: string, path: string) {
  const parts = partsOf(path);
  const name = parts.pop();
  if (!name) throw storageError(400, "请选择工作空间内的文件或子文件夹");
  return { name, parent: await descend(await rootFor(directory), parts) };
}

async function findEntry(parent: FileSystemDirectoryHandle, name: string): Promise<FileSystemFileHandle | FileSystemDirectoryHandle | undefined> {
  try { return await parent.getFileHandle(name); }
  catch (error) {
    if (!(error instanceof DOMException)) throw error;
    if (error.name === "NotFoundError") return;
    if (error.name !== "TypeMismatchError") throw error;
    return await parent.getDirectoryHandle(name);
  }
}

export const localDigest = async (blob: Blob) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer())),
  value => value.toString(16).padStart(2, "0")).join("");

export async function createLocalDirectories(directory: string, names: string[]) {
  try {
    const root = await rootFor(directory);
    for (const path of names) await descend(root, partsOf(path), true);
  } catch (error) { normalizeError(error); }
}

export async function listLocalFiles(directory: string, path = "") {
  const parts = partsOf(path);
  try {
    const current = await descend(await rootFor(directory), parts);
    const entries = [];
    for await (const entry of current.values()) entries.push({ name: entry.name, path: [...parts, entry.name].join("/"), type: entry.kind });
    return entries.sort((left, right) => left.name.localeCompare(right.name, "zh-CN", { numeric: true }));
  } catch (error) { normalizeError(error); }
}

export async function readBrowserFile(directory: string, path: string) {
  try {
    const { name, parent } = await parentOf(directory, path);
    return await (await parent.getFileHandle(name)).getFile();
  } catch (error) { return normalizeError(error); }
}

export async function readLocalFile(directory: string, path: string) {
  const blob = await readBrowserFile(directory, path);
  if (blob.size > maximumFileSize) throw storageError(413, "单个文件最多 100 MB");
  return { blob, hash: await localDigest(blob), mtime: blob.lastModified };
}

async function writeFile(handle: FileSystemFileHandle, blob: Blob) {
  const writer = await handle.createWritable();
  try {
    await writer.write(blob);
    await writer.close();
  } catch (error) {
    await writer.abort().catch(() => {});
    throw error;
  }
}

function mutate<T>(directory: string, action: () => Promise<T>) {
  // ACT: 同一网站的标签页按文件夹串行提交。桌面程序直接写盘时，由哈希校验检测已出现的内容变化。
  return navigator.locks.request("zeroMuFolder:" + directory, () => action().catch(normalizeError));
}

export function writeLocalFile(directory: string, path: string, blob: Blob, exclusive = false, expectedHash?: string) {
  if (blob.size > maximumFileSize) throw storageError(413, "单个文件最多 100 MB");
  return mutate(directory, async () => {
    const { name, parent } = await parentOf(directory, path);
    const present = await findEntry(parent, name);
    if (present && (exclusive || present.kind !== "file")) throw storageError(409, "文件名已被占用", "EEXIST");
    if (expectedHash && (!present || await localDigest(await (present as FileSystemFileHandle).getFile()) !== expectedHash)) {
      throw storageError(409, "本地文件已在其他窗口修改", "ESTALE");
    }
    await writeFile((present as FileSystemFileHandle | undefined) ?? await parent.getFileHandle(name, { create: true }), blob);
  });
}

export function mkdirLocal(directory: string, path: string) {
  return mutate(directory, async () => {
    const { name, parent } = await parentOf(directory, path);
    if (await findEntry(parent, name)) throw storageError(409, "目录名已被占用", "EEXIST");
    await parent.getDirectoryHandle(name, { create: true });
  });
}

type EntryHandle = FileSystemFileHandle | FileSystemDirectoryHandle;
async function copyEntry(source: EntryHandle, parent: FileSystemDirectoryHandle, name: string): Promise<() => Promise<boolean>> {
  if (source.kind === "file") {
    const file = source as FileSystemFileHandle;
    const snapshot = await file.getFile();
    await writeFile(await parent.getFileHandle(name, { create: true }), snapshot);
    return async () => {
      const latest = await file.getFile();
      return latest.size === snapshot.size && latest.lastModified === snapshot.lastModified;
    };
  }
  const folder = source as FileSystemDirectoryHandle;
  const target = await parent.getDirectoryHandle(name, { create: true });
  const children = new Map<string, () => Promise<boolean>>();
  for await (const child of folder.values()) children.set(child.name, await copyEntry(child as EntryHandle, target, child.name));
  return async () => {
    let count = 0;
    for await (const item of folder.values()) {
      if (!await children.get(item.name)?.()) return false;
      count++;
    }
    return count === children.size;
  };
}

export function renameLocal(directory: string, path: string, target: string) {
  const source = localPath(directory, path);
  const destination = localPath(directory, target);
  if (source === destination) return Promise.resolve();
  if (destination.startsWith(source + "/")) throw storageError(400, "不能将文件夹移入自身");
  return mutate(directory, async () => {
    const from = await parentOf(directory, path);
    const to = await parentOf(directory, target);
    const entry = await findEntry(from.parent, from.name);
    if (!entry) throw storageError(404, "找不到原文件", "ENOENT");
    if (await findEntry(to.parent, to.name)) throw storageError(409, "目标名称已存在", "EEXIST");
    // ACT: Chromium 的普通磁盘目录没有可靠的移动接口。复制完成且源目录未变化时才移除源文件。
    try {
      const unchanged = await copyEntry(entry, to.parent, to.name);
      if (!await unchanged()) throw storageError(409, "本地文件在复制期间发生变化");
      await from.parent.removeEntry(from.name, { recursive: entry.kind === "directory" });
    } catch (error) {
      throw storageError(409, "文件未能完整移动，请检查原位置和目标位置：" + (error as Error).message);
    }
  });
}

export function removeLocal(directory: string, path: string, recursive: boolean) {
  return mutate(directory, async () => {
    const { name, parent } = await parentOf(directory, path);
    await parent.removeEntry(name, { recursive });
  });
}

export async function readLocalJson<T>(directory: string, path: string) {
  const entry = await readLocalFile(directory, path);
  return { value: JSON.parse(await entry.blob.text()) as T, hash: entry.hash };
}

export const writeLocalJson = (directory: string, path: string, value: unknown, exclusive = false, expectedHash?: string) =>
  writeLocalFile(directory, path, new Blob([JSON.stringify(value, null, 2) + "\n"], { type: "application/json" }), exclusive, expectedHash);

