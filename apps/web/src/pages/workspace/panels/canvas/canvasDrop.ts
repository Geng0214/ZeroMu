import axios from "axios";
import assetClient from "@/lib/assetClient";
import type { useVueFlow, XYPosition } from "@vue-flow/core";
import { nodeMediaDirectory, uploadNodeFile } from "@toonflow/nodes-scaffold/workspaceFiles";
import type { NodeOutput } from "@toonflow/nodes-scaffold/values";
import useWorkspaceFiles from "@/lib/workspaceFiles";

const assetDragType = "application/toonflow-asset";
const fileMimeTypes: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif",
  avif: "image/avif", apng: "image/apng", bmp: "image/bmp", svg: "image/svg+xml", ico: "image/x-icon", tif: "image/tiff", tiff: "image/tiff",
  mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mov: "video/quicktime", mkv: "video/x-matroska", avi: "video/x-msvideo", ogv: "video/ogg",
  mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", opus: "audio/opus", flac: "audio/flac", m4a: "audio/mp4", aac: "audio/aac",
  txt: "text/plain", md: "text/markdown", markdown: "text/markdown", csv: "text/csv", log: "text/plain",
  json: "application/json", xml: "application/xml", html: "text/html", css: "text/css", js: "text/javascript", ndjson: "application/x-ndjson",
};

export function canvasFileMimeType(name: string) {
  return fileMimeTypes[name.split(".").at(-1)?.toLowerCase() ?? ""];
}

export function canvasImportError(error: unknown) {
  return (axios.isAxiosError<{ message?: string }>(error) && error.response?.data?.message)
    || (error instanceof Error ? error.message : "文件导入失败");
}

export function startAssetDrag(event: DragEvent, entry: { type: string; path: string }, directory: string) {
  if (entry.type !== "file" || !event.dataTransfer) return;
  event.dataTransfer.effectAllowed = "copy";
  event.dataTransfer.setData(assetDragType, JSON.stringify({ path: entry.path, directory }));
}

export function isCanvasFileDrag(event: DragEvent) {
  return event.dataTransfer?.types.some(type => type === assetDragType || type === "Files") ?? false;
}

export type CanvasImportSource = { name: string; read: (signal: AbortSignal) => File | Promise<File> };
export type CanvasImportEntry = { source: CanvasImportSource; position: XYPosition };
export type CanvasImportResult = { added: number; failed: { entry: CanvasImportEntry; reason: string }[] };

type CanvasFileContext = {
  directory: string;
  canvasId: string;
  availableNodes: { type: string }[];
  signal: AbortSignal;
  flow: Pick<ReturnType<typeof useVueFlow>, "addNodes">;
};

export function canvasAssetSource(path: string, directory: string): CanvasImportSource {
  const name = path.split("/").at(-1)!;
  return {
    name,
    async read(signal) {
      const { data } = await assetClient.get<Blob>("/api/assets/read", { params: { directory, path }, responseType: "blob", signal });
      return new File([data], name, { type: data.type });
    },
  };
}

export function canvasFileSources(files: File[]): CanvasImportSource[] {
  return files.map(file => ({ name: file.name, read: () => file }));
}

export function droppedCanvasSources(transfer: DataTransfer) {
  const payload = transfer.getData(assetDragType);
  if (!payload) return canvasFileSources(Array.from(transfer.files));
  const asset = JSON.parse(payload) as { path?: unknown; directory?: unknown } | null;
  if (typeof asset?.path !== "string" || !asset.path || typeof asset.directory !== "string" || !asset.directory) {
    throw new Error("素材拖拽信息已失效，请重新选择");
  }
  return [canvasAssetSource(asset.path, asset.directory)];
}

export function canvasImportEntries(sources: CanvasImportSource[], position: XYPosition): CanvasImportEntry[] {
  return sources.map((source, index) => ({
    source,
    position: { x: position.x + index * 32, y: position.y + index * 44 },
  }));
}

export async function importCanvasFiles(entries: CanvasImportEntry[], context: CanvasFileContext): Promise<CanvasImportResult> {
  const { signal, flow, availableNodes } = context;
  const files = useWorkspaceFiles(context.directory);
  const result: CanvasImportResult = { added: 0, failed: [] };
  for (const entry of entries) {
    if (signal.aborted) break;
    const id = crypto.randomUUID();
    let copiedPath: string | undefined;
    try {
      const file = await entry.source.read(signal);
      signal.throwIfAborted();
      const fileType = file.type.split(";")[0]!.trim().toLowerCase();
      const mimeType = !fileType || fileType === "application/octet-stream" ? canvasFileMimeType(file.name) ?? fileType : fileType;
      const kind = mimeType.startsWith("image/") ? "image" : mimeType.startsWith("audio/") ? "audio" : mimeType.startsWith("video/") ? "video"
        : mimeType.startsWith("text/") || /^application\/(json|xml|javascript|x-ndjson)$/.test(mimeType) ? "text" : undefined;
      if (!kind) throw new Error("该文件类型暂不支持导入画布");
      const type = "remote-" + kind + "Node";
      if (!availableNodes.some(node => node.type === type)) throw new Error("请先安装并启用对应的基础节点");
      let output: NodeOutput | undefined;
      let textSnapshot: string | undefined;
      if (kind === "text") {
        textSnapshot = await file.text();
      } else {
        copiedPath = await uploadNodeFile(files, id, file, nodeMediaDirectory(context.canvasId, id));
        output = { dataType: kind === "image" ? "IMAGE" : kind === "audio" ? "AUDIO" : "VIDEO", value: { url: copiedPath, mimeType } };
      }
      signal.throwIfAborted();
      flow.addNodes({ id, type, position: entry.position,
        data: kind === "text" ? { label: file.name, textSnapshot } : { label: file.name, outputs: { [kind]: output } } });
      result.added++;
    } catch (error) {
      let reason = canvasImportError(error);
      if (copiedPath) {
        try { await files.remove(copiedPath); }
        catch (cleanupError) { reason += " · " + canvasImportError(cleanupError); }
      }
      if (!signal.aborted) result.failed.push({ entry, reason });
    }
  }
  return result;
}
