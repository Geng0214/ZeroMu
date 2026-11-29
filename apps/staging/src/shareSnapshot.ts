import { z } from "zod";
import { canvasAsset, canvasText, coreNodes, coreType, normalNodeData } from "./pilotCanvas";
import type { ProjectView } from "./pilotCanvas";

const nodeId = z.string().min(1).max(200);
export const reportReasons = {
  privacy: "泄露隐私",
  rights: "侵犯权益",
  harmful: "有害内容",
  other: "其他",
};
export type ShareReportReason = keyof typeof reportReasons;

export const shareSelection = z.object({
  title: z.string().trim().min(1).max(120),
  revision: z.number().int().nonnegative(),
  nodes: z.array(z.object({ id: nodeId, text: z.boolean(), media: z.boolean() })).min(1).max(500),
}).refine(value => new Set(value.nodes.map(node => node.id)).size === value.nodes.length);

export type ShareSelection = z.infer<typeof shareSelection>;
export type SharedNode = {
  id: string;
  position: { x: number; y: number };
  label: string;
  kind: string;
  text?: string;
  media?: { id: string; mime: string; generated: boolean };
};
export type ShareSnapshot = {
  title: string;
  nodes: SharedNode[];
  edges: { id: string; source: string; target: string }[];
};
export type ShareView = { token: string; published: number; sourceRevision: number; snapshot: ShareSnapshot };

export function projectShareSnapshot(project: ProjectView, selection: ShareSelection): ShareSnapshot {
  const items = new Map(selection.nodes.map(item => [item.id, item]));
  const nodes = project.canvas.nodes.flatMap(node => {
    const options = items.get(node.id);
    if (!options) return [];
    const data = normalNodeData(node.data);
    const type = coreType(node.type);
    const kind = type ? coreNodes[type] : "只读节点";
    const label = typeof data.label === "string" && data.label.trim() ? data.label.trim().slice(0, 120) : kind;
    const media = options.media ? canvasAsset(node, project.assets) : undefined;
    return [{
      id: node.id,
      position: { x: node.position.x, y: node.position.y },
      label,
      kind,
      text: options.text && node.type === "remote-textNode" ? canvasText(node).slice(0, 30_000) : undefined,
      media: media ? { id: media.id, mime: media.mime, generated: project.jobs.some(job => job.assetId === media.id) } : undefined,
    }];
  });
  const edges = project.canvas.edges.filter(edge => items.has(edge.source) && items.has(edge.target))
    .map(({ id, source, target }) => ({ id, source, target }));
  return { title: selection.title, nodes, edges };
}
