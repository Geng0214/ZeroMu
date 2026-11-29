import { mediaType } from "./pilotCanvas";
import type { JobKind } from "./pilotCanvas";

type StudioResponse = {
  code?: string;
  output?: {
    task_id?: string;
    task_status?: string;
    code?: string;
    video_url?: string;
    choices?: { message?: { content?: { image?: string }[] } }[];
  };
};

const maxBytes = 24 * 1024 * 1024;
const studioEndpoint = process.env.ZEROMU_STUDIO_ENDPOINT;
const studioKey = process.env.DASHSCOPE_API_KEY;
if (studioEndpoint && !/^https:\/\/[a-z0-9-]+\.(?:cn-beijing|ap-southeast-1)\.maas\.aliyuncs\.com$/i.test(studioEndpoint)) {
  throw new Error("ZEROMU_STUDIO_ENDPOINT 必须是北京或新加坡的百炼业务空间地址，不带路径");
}
export const studioReady = Boolean(studioEndpoint && studioKey);

function providerError(code: string | undefined, status?: number) {
  const label = code && /^[a-z0-9_.-]{1,96}$/i.test(code) ? code : status;
  return label ? `百炼任务异常（${label}）` : "百炼任务失败";
}

export async function submitJob(kind: JobKind, prompt: string, reference?: Buffer) {
  const image = kind === "image";
  const promptOptions = { prompt_extend: false, watermark: true };
  const body = image
    ? { model: "wan2.6-t2i", input: { messages: [{ role: "user", content: [{ text: prompt }] }] }, parameters: { ...promptOptions, size: "1696*960", n: 1 } }
    : {
      model: "wan2.6-i2v-flash",
      input: { prompt, img_url: `data:image/png;base64,${reference?.toString("base64")}` },
      parameters: { ...promptOptions, resolution: "720P", duration: 5, audio: false },
    };
  const path = image ? "/image-generation/generation" : "/video-generation/video-synthesis";
  const response = await fetch(`${studioEndpoint}/api/v1/services/aigc${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${studioKey}`, "Content-Type": "application/json", "X-DashScope-Async": "enable" },
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  const result: StudioResponse = await response.json().catch(() => ({}));
  const id = result.output?.task_id;
  if (response.ok && id && /^[a-z0-9-]{1,120}$/i.test(id)) return { id };
  const message = providerError(result.code, response.status);
  if ([400, 401, 402, 403, 404, 422, 429].includes(response.status)) return { message };
  throw new Error(message);
}

export async function queryJob(id: string, kind: JobKind) {
  const response = await fetch(`${studioEndpoint}/api/v1/tasks/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${studioKey}` },
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error("暂时不能查询百炼任务");
  const result: StudioResponse = await response.json();
  const output = result.output;
  if (output?.task_status === "FAILED" || output?.task_status === "CANCELED") return { message: providerError(output.code ?? result.code) };
  if (output?.task_status !== "SUCCEEDED") return {};
  const url = kind === "image"
    ? output.choices?.flatMap(choice => choice.message?.content ?? []).find(content => content.image)?.image
    : output.video_url;
  if (!url) return { message: "百炼已完成任务但未返回媒体地址" };
  return { url };
}

export async function downloadResult(url: string, kind: JobKind) {
  const source = new URL(url);
  if (source.protocol !== "https:" || source.port || source.username || source.password ||
    !/^[a-z0-9-]+\.oss-[a-z0-9-]+\.aliyuncs\.com$/i.test(source.hostname)) throw new Error("结果地址不在允许的百炼 OSS 域名中");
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
  if (mime !== (kind === "image" ? "image/png" : "video/mp4")) throw new Error("百炼返回的媒体格式不符合预期");
  if (kind === "image" && bytes.length > 20 * 1024 * 1024) throw new Error("生成图超过视频首帧大小限制");
  return { bytes, mime };
}
