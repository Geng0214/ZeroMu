type coverNode = { id: string; position: { x: number; y: number }; dimensions?: { width?: number; height?: number } };
type coverEdge = { source: string; target: string };

// 将画布快照渲染为封面缩略图（节点框 + 连线俯视图）；空画布或环境不支持时返回 null，不写封面文件。
export async function renderCanvasCover(snapshot: { nodes: coverNode[]; edges: coverEdge[] }): Promise<Blob | null> {
  if (!snapshot.nodes.length || typeof OffscreenCanvas === "undefined") return null;
  const sized = snapshot.nodes.map(node => ({
    x: node.position.x, y: node.position.y,
    width: node.dimensions?.width && node.dimensions.width > 0 ? node.dimensions.width : 220,
    height: node.dimensions?.height && node.dimensions.height > 0 ? node.dimensions.height : 120,
    id: node.id,
  }));
  const pad = 60;
  const left = Math.min(...sized.map(node => node.x)) - pad;
  const top = Math.min(...sized.map(node => node.y)) - pad;
  const width = Math.max(...sized.map(node => node.x + node.width)) - left + pad;
  const height = Math.max(...sized.map(node => node.y + node.height)) - top + pad;
  const coverWidth = 640, coverHeight = 360;
  // 画布内容小于封面时限制放大，避免几个节点被拉得过大。
  const zoom = Math.min(coverWidth / width, coverHeight / height, 1.5);
  const offsetX = (coverWidth - width * zoom) / 2;
  const offsetY = (coverHeight - height * zoom) / 2;
  const canvas = new OffscreenCanvas(coverWidth, coverHeight);
  const context = canvas.getContext("2d");
  if (!context) return null;
  const toCoverX = (value: number) => (value - left) * zoom + offsetX;
  const toCoverY = (value: number) => (value - top) * zoom + offsetY;
  const byId = new Map(sized.map(node => [node.id, node]));
  const centerX = (node: (typeof sized)[number]) => toCoverX(node.x + node.width / 2);
  const centerY = (node: (typeof sized)[number]) => toCoverY(node.y + node.height / 2);
  context.lineWidth = 1.5;
  context.strokeStyle = "rgba(100, 116, 139, 0.75)";
  for (const edge of snapshot.edges) {
    const source = byId.get(edge.source), target = byId.get(edge.target);
    if (!source || !target) continue;
    context.beginPath();
    context.moveTo(centerX(source), centerY(source));
    context.lineTo(centerX(target), centerY(target));
    context.stroke();
  }
  context.fillStyle = "rgba(59, 130, 246, 0.18)";
  context.strokeStyle = "rgba(59, 130, 246, 0.85)";
  for (const node of sized) {
    const x = toCoverX(node.x), y = toCoverY(node.y), w = Math.max(node.width * zoom, 6), h = Math.max(node.height * zoom, 6);
    context.beginPath();
    if (typeof context.roundRect === "function") context.roundRect(x, y, w, h, 6);
    else context.rect(x, y, w, h);
    context.fill();
    context.stroke();
  }
  return canvas.convertToBlob({ type: "image/webp", quality: 0.85 });
}
