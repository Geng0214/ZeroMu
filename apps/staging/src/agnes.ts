import { mediaType } from "./pilotCanvas";
import type { JobKind } from "./pilotCanvas";

type AgnesResponse = {
  code?: string;
  error?: { code?: string; message?: string };
  message?: string;
  detail?: string;
  data?: { url?: string }[];
  video_id?: string;
  status?: string;
  url?: string;
  choices?: { message?: { content?: string | null; tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[] } }[];
};

const apiOrigin = "https://apihub.agnes-ai.com";
const videoModel = "agnes-video-2.5-flash";
const maxBytes = 24 * 1024 * 1024;
const apiKey = process.env.AGNES_API_KEY;
export const agnesReady = Boolean(apiKey);
export const agentModel = "agnes-2.5-flash";

async function request(path: string, body?: object) {
  const response = await fetch(new URL(path, apiOrigin), {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${apiKey}`, ...(body && { "Content-Type": "application/json" }) },
    body: body && JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(body ? 110_000 : 15_000),
  });
  const result: AgnesResponse = await response.json().catch(() => ({}));
  return { response, result };
}

export async function submitJob(kind: JobKind, prompt: string, firstFrame?: string) {
  const image = kind === "image";
  const { response, result } = await request(image ? "/v1/images/generations" : "/v1/videos", image
    ? { model: "agnes-image-2.5-flash", prompt, size: "1K", ratio: "16:9", extra_body: { response_format: "url" } }
    : { model: videoModel, prompt, mode: "keyframe", first_frame: firstFrame, seconds: "5", size: "720P" });
  const header = response.headers.get("x-request-id") ?? response.headers.get("request-id");
  const ref = header && /^[a-z0-9_.:-]{1,200}$/i.test(header) ? header : null;
  if (response.ok) {
    if (image && typeof result.data?.[0]?.url === "string") return { outcome: "accepted" as const, url: result.data[0].url, ref };
    if (!image && result.video_id && /^[a-z0-9_-]{1,200}$/i.test(result.video_id)) return { outcome: "accepted" as const, id: result.video_id, ref };
  }
  if ([400, 401, 402, 403, 404, 422, 429].includes(response.status)) {
    const code = result.code ?? result.error?.code;
    const label = typeof code === "string" && /^[a-z0-9_.-]{1,96}$/i.test(code) ? ` ${code}` : "";
    const explanation = result.error?.message ?? result.detail ?? result.message;
    const detail = typeof explanation === "string" ? explanation.replace(/https?:\/\/\S+|\bsk-[a-z0-9_-]+/gi, "[已隐藏]").replace(/\s+/g, " ").trim().slice(0, 180) : "";
    return { outcome: "rejected" as const, message: `Agnes 拒绝请求（HTTP ${response.status}${label}）${detail ? `，${detail}` : ""}`, ref };
  }
  return { outcome: "unknown" as const, message: `Agnes 未返回可确认的任务结果（HTTP ${response.status}）`, ref };
}

export async function requestAgentTurn(messages: unknown[], tools: unknown[]) {
  const { response, result } = await request("/v1/chat/completions", {
    model: agentModel, messages, max_tokens: 1000, stream: false,
    ...(tools.length ? { tools } : {}),
  });
  const message = result.choices?.[0]?.message;
  if (!response.ok || !message) throw new Error("Agnes 文本服务暂不可用");
  return {
    text: typeof message.content === "string" ? message.content.slice(0, 16000) : "",
    calls: (message.tool_calls ?? []).slice(0, 4).flatMap(item => {
      const { name, arguments: args } = item.function ?? {};
      return item.id && /^[a-zA-Z\d_-]{1,128}$/.test(item.id) && name && /^[a-zA-Z\d_]{1,64}$/.test(name) && typeof args === "string" && args.length <= 3500
        ? [{ id: item.id, name, args }] : [];
    }),
  };
}

export async function queryVideo(id: string) {
  const search = new URLSearchParams({ video_id: id, model_name: videoModel });
  const { response, result } = await request(`/agnesapi?${search}`);
  if (!response.ok) throw new Error("暂时不能查询 Agnes 任务");
  if (result.status === "failed") return { terminal: "failed" as const };
  if (result.status === "canceled" || result.status === "cancelled") return { terminal: "cancelled" as const };
  if (result.status !== "completed") return {};
  return typeof result.url === "string" ? { url: result.url } : { missingUrl: true };
}

export async function downloadResult(url: string, kind: JobKind) {
  const source = new URL(url);
  const ownedHost = source.hostname === "platform-outputs.agnes-ai.space" ||
    source.hostname === "storage.googleapis.com" || source.hostname.endsWith(".storage.googleapis.com") ||
    source.hostname.endsWith(".cloudfront.net") || source.hostname.endsWith(".agnes-ai.com") || source.hostname.endsWith(".agnes-ai.cn");
  if (source.protocol !== "https:" || source.port || source.username || source.password || !ownedHost) {
    throw new Error("Agnes 结果地址未通过校验");
  }
  const response = await fetch(source, { redirect: "error", signal: AbortSignal.timeout(90_000) });
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > maxBytes) throw new Error("媒体下载失败或超过限制");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > maxBytes) throw new Error("媒体超过限制");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const bytes = Buffer.concat(chunks, length);
  const mime = mediaType(bytes);
  if (!mime || (kind === "image" ? !mime.startsWith("image/") : mime !== "video/mp4")) throw new Error("Agnes 返回的媒体格式不符合预期");
  return { bytes, mime };
}
