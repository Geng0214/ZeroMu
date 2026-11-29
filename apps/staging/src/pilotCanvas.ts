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
export type JobState = "queued" | "submitting" | "running" | "complete" | "failed" | "unknown";
export type JobView = { kind: JobKind; state: JobState; id: string; prompt: string; message: string | null; assetId: string | null };
export type ProjectView = {
  id: string;
  name: string;
  revision: number;
  canvas: CanvasView;
  assets: { id: string; path: string; mime: string }[];
  jobs: JobView[];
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

export function nodeMediaKind(type?: string) {
  if (type === "remote-imageNode" || type === "remote-imageGenerationNode") return "image";
  if (type === "remote-videoNode" || type === "remote-videoGenerationNode") return "video";
}

export function normalNodeData(data: unknown) {
  return data && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : {};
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

export function mediaType(body: Buffer) {
  if (body.length < 12) return;
  if (body.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (body[0] === 255 && body[1] === 216 && body[2] === 255) return "image/jpeg";
  if (body.toString("ascii", 0, 4) === "RIFF" && body.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (body.toString("ascii", 4, 8) === "ftyp") return "video/mp4";
  if (body.readUInt32BE(0) === 0x1a45dfa3 && body.subarray(0, 128).includes("webm")) return "video/webm";
}
