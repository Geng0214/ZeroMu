import { z } from "zod";

const identifier = z.string().min(1).max(200);
export const position = z.object({ x: z.number(), y: z.number() });
export const canvasSchema = z.looseObject({
  toonflowCanvas: z.literal(true),
  nodes: z.array(z.looseObject({ id: identifier, type: z.string().optional(), position, data: z.unknown().optional() })).max(500),
  edges: z.array(z.looseObject({ id: identifier, source: identifier, target: identifier })).max(1500),
  viewport: position.extend({ zoom: z.number().positive() }),
  bundledAssets: z.array(z.object({ path: z.string().min(1).max(500), base64: z.base64() })).max(150).default([]),
}).superRefine((document, context) => {
  const nodes = new Set(document.nodes.map(node => node.id));
  const edges = new Set(document.edges.map(edge => edge.id));
  const assets = new Set(document.bundledAssets.map(asset => asset.path.replaceAll("\\", "/")));
  if (nodes.size !== document.nodes.length || edges.size !== document.edges.length || assets.size !== document.bundledAssets.length) {
    context.addIssue({ code: "custom", message: "节点、连线或媒体路径重复" });
  }
  if (document.edges.some(edge => !nodes.has(edge.source) || !nodes.has(edge.target))) {
    context.addIssue({ code: "custom", message: "连线引用了不存在的节点" });
  }
});

export type CanvasDocument = z.output<typeof canvasSchema>;
export type JobKind = "image" | "video";
export type JobState = "queued" | "submitting" | "running" | "complete" | "failed" | "unknown";
export type JobView = { kind: JobKind; state: JobState; id: string; prompt: string; message: string | null; assetId: string | null };
export type ProjectView = {
  id: string;
  name: string;
  revision: number;
  canvas: Pick<CanvasDocument, "nodes" | "edges" | "viewport">;
  assets: { id: string; path: string; mime: string }[];
  jobs: JobView[];
};

export function mediaType(body: Buffer) {
  if (body.length < 12) return;
  if (body.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (body[0] === 255 && body[1] === 216 && body[2] === 255) return "image/jpeg";
  if (body.toString("ascii", 0, 4) === "RIFF" && body.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (body.toString("ascii", 4, 8) === "ftyp") return "video/mp4";
}
