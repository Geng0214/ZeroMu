import { z } from "zod";

const identifier = z.string().min(1).max(200);
export const position = z.object({ x: z.number(), y: z.number() });
export const viewportSchema = position.extend({ zoom: z.number().positive() });
const nodeSchema = z.looseObject({ id: identifier, type: z.string().optional(), position, data: z.unknown().optional() });
const edgeSchema = z.looseObject({
  id: identifier, source: identifier, target: identifier,
  sourceHandle: identifier.nullish(), targetHandle: identifier.nullish(),
});
const assetPath = z.string().min(1).max(500).refine(value => !/^[\\/]|[:\x00-\x1f]/.test(value)
  && normalizeAssetPath(value).split("/").every(part => part && part !== "." && part !== ".."));
export const canvasSchema = z.looseObject({
  toonflowCanvas: z.literal(true),
  nodes: z.array(nodeSchema).max(500),
  edges: z.array(edgeSchema).max(1500),
  viewport: viewportSchema,
  bundledAssets: z.array(z.object({ path: assetPath, base64: z.base64() })).max(150).optional(),
}).superRefine((document, context) => {
  const nodes = new Set(document.nodes.map(node => node.id));
  const edges = new Set(document.edges.map(edge => edge.id));
  const assets = document.bundledAssets ?? [];
  if (nodes.size !== document.nodes.length || edges.size !== document.edges.length || new Set(assets.map(asset => normalizeAssetPath(asset.path))).size !== assets.length) {
    context.addIssue({ code: "custom", message: "节点、连线或媒体路径重复" });
  }
  if (document.edges.some(edge => !nodes.has(edge.source) || !nodes.has(edge.target))) {
    context.addIssue({ code: "custom", message: "连线引用了不存在的节点" });
  }
});

export type CanvasDocument = z.output<typeof canvasSchema>;
export type CanvasNode = CanvasDocument["nodes"][number];
export type CanvasView = Pick<CanvasDocument, "toonflowCanvas" | "nodes" | "edges" | "viewport">;
export type ProjectUpdate = { name: string; revision: number; canvas: CanvasView };
export type JobKind = "image" | "video";
export type JobState = "queued" | "submitting" | "running" | "saving" | "complete" | "failed" | "rejected" | "cancelled" | "unknown";
export type JobView = {
  kind: JobKind; state: JobState; id: string; nodeId: string | null; prompt: string; message: string | null;
  assetId: string | null; estimate: number; created: number; providerRef: string | null; submitCount: number;
  chargeState: "legacy" | "held" | "estimated" | "confirmed" | "released";
};
export type JobRequest = { kind: JobKind; nodeId: string; afterJobId?: string; sourceAssetId?: string };
export type GenerationQuota = { accountUsed: number; accountLimit: number; siteUsed: number; siteLimit: number; remaining: number };
export type JobReview = JobView & { projectName: string; username: string; providerId: string | null; canResume: boolean };
export const generationEstimate = { image: 10, video: 125 };
export const activeJobStates: JobState[] = ["queued", "submitting", "running", "saving"];
export const generationLabels: Record<JobState, string> = {
  queued: "排队中", submitting: "正在提交", running: "生成中", saving: "保存中", complete: "已保存",
  failed: "生成失败", rejected: "请求被拒绝", cancelled: "任务已取消", unknown: "待核对",
};
export type CanvasAsset = { id: string; path: string; mime: string; generated: boolean };
export type ProjectView = {
  id: string;
  name: string;
  revision: number;
  canvas: CanvasView;
  assets: CanvasAsset[];
  jobs: JobView[];
  quota: GenerationQuota;
};

export const coreNodes = {
  "remote-textNode": "文本",
  "remote-imageNode": "图片",
  "remote-videoNode": "视频",
  "remote-imageGenerationNode": "图片生成",
  "remote-videoGenerationNode": "视频生成",
};
export type CoreNode = keyof typeof coreNodes;
export function coreType(type?: string): CoreNode | undefined {
  return type && Object.hasOwn(coreNodes, type) ? type as CoreNode : undefined;
}

export function nodeMediaKind(type?: string): JobKind | undefined {
  if (type === "remote-imageNode" || type === "remote-imageGenerationNode") return "image";
  if (type === "remote-videoNode" || type === "remote-videoGenerationNode") return "video";
}

export function normalNodeData(data: unknown) {
  return data && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : {};
}

export function canvasText(node: CanvasNode) {
  const data = normalNodeData(node.data);
  const value = node.type === "remote-textNode" ? data.textSnapshot ?? normalNodeData(normalNodeData(data.outputs).text).value : data.prompt;
  return typeof value === "string" ? value : "";
}

export function linkedText(canvas: CanvasView, node: CanvasNode) {
  const incoming = new Set(canvas.edges.filter(edge => edge.target === node.id).map(edge => edge.source));
  return [...canvas.nodes.filter(item => incoming.has(item.id) && item.type === "remote-textNode").map(canvasText), canvasText(node)]
    .map(value => value.trim()).filter(Boolean).join("\n\n");
}

export function canvasAsset(node: CanvasNode, assets: ProjectView["assets"]) {
  const kind = nodeMediaKind(node.type);
  if (!kind) return;
  const data = normalNodeData(node.data);
  const output = normalNodeData(normalNodeData(data.outputs)[kind]).value;
  const path = normalNodeData(output).url ?? (typeof output === "string" ? output : undefined) ?? data[`${kind}Path`] ?? data.url ?? data.path;
  return assets.find(asset => asset.mime.startsWith(`${kind}/`) && (typeof data.stagingAssetId === "string"
    ? asset.id === data.stagingAssetId
    : typeof path === "string" && normalizeAssetPath(asset.path) === normalizeAssetPath(path)));
}

export function bindNodeAsset(node: CanvasNode, kind: JobKind, asset: Pick<CanvasAsset, "id" | "path" | "mime">) {
  const data = normalNodeData(node.data);
  const outputs = normalNodeData(data.outputs);
  const output = normalNodeData(outputs[kind]);
  const value = { ...normalNodeData(output.value), url: asset.path, mimeType: asset.mime };
  const paths = Object.fromEntries([`${kind}Path`, "url", "path"].filter(key => typeof data[key] === "string").map(key => [key, asset.path]));
  return { ...data, ...paths, stagingAssetId: asset.id, outputs: { ...outputs, [kind]: { ...output, dataType: kind.toUpperCase(), value } } };
}

export function quotaUsd(milliUsd: number) {
  return `$${(milliUsd / 1000).toFixed(3)}`;
}

export function normalizeAssetPath(path: string) {
  return path.replaceAll("\\", "/");
}

export function inspectCanvas(canvas: CanvasView, paths: string[]) {
  const available = new Set(paths.map(normalizeAssetPath));
  const referenced = new Set<string>();
  JSON.stringify(canvas.nodes, (key, value: unknown) => {
    if (typeof value === "string" && value.length <= 500 && !/^[a-z]+:\/\//i.test(value) && /\.[a-z\d]{1,10}$/i.test(value)) {
      const path = normalizeAssetPath(value);
      if (/^(assets|studioReferences|media|references)\//.test(path) || /^canvases\/[^/]+\/media\//.test(path)
        || ["url", "path", "textPath", "modelPath", "imagePath", "videoPath"].includes(key)) referenced.add(path);
    }
    return value;
  });
  return {
    bundled: available.size,
    missing: [...referenced].filter(path => !available.has(path)),
    unsupported: [...new Set(canvas.nodes.filter(node => !coreType(node.type)).map(node => node.type || "未指定类型"))],
  };
}

export const maxUploadBytes = 24 * 1024 * 1024;

export function mediaType(body: Uint8Array) {
  if (body.length < 12) return;
  const text = (start: number, end: number) => String.fromCharCode(...body.subarray(start, end));
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => body[index] === byte)) return "image/png";
  if (body[0] === 255 && body[1] === 216 && body[2] === 255) return "image/jpeg";
  if (text(0, 4) === "RIFF" && text(8, 12) === "WEBP") return "image/webp";
  if (text(4, 8) === "ftyp") return "video/mp4";
  if (text(0, 4) === "\x1a\x45\xdf\xa3" && text(0, 128).includes("webm")) return "video/webm";
}
