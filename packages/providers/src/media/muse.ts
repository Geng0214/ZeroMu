const rules = [
  {
    type: "input",
    field: "baseUrl" as const,
    title: "桥服务地址",
    value: "http://127.0.0.1:18610/v1",
    props: { placeholder: "http://127.0.0.1:18610/v1" },
  },
  {
    type: "input",
    field: "apiKey" as const,
    title: "桥密钥",
    value: "",
    props: { type: "password", showPassword: true, autocomplete: "off" },
  },
] as const;

const version = "1.0.0";
const defaultBaseUrl = "http://127.0.0.1:18610/v1";

function mediaUrl(input: MediaInput) {
  if (input.type === "url") return input.url;
  const data = input.type === "binary" ? Buffer.from(input.data).toString("base64") : input.data;
  return data.startsWith("data:") ? data : `data:${input.mimeType};base64,${data}`;
}

/** 参考素材统一写成 { url }；Data URL、公网地址和本地读取的字节都由桥按同一字段接收。 */
function referenceItems(inputs: MediaInput[] | undefined) {
  return (inputs ?? []).map(input => ({ url: mediaUrl(input) }));
}

function wait(signal: AbortSignal, ms: number) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal.addEventListener("abort", abort, { once: true });
  });
}

function resolveBaseUrl(config: { baseUrl?: string }) {
  return (config.baseUrl?.trim() || defaultBaseUrl).replace(/\/+$/, "");
}

/** 桥默认返回 URL，声明返回 base64 时按文件头判断格式，避免落盘扩展名错误。 */
function sniffImageMime(base64: string) {
  if (base64.startsWith("UklGR")) return "image/webp";
  if (base64.startsWith("iVBOR")) return "image/png";
  if (base64.startsWith("/9j/")) return "image/jpeg";
  return "image/webp";
}

export default {
  id: "muse",
  label: "Muse（muse.ai 桥）",
  version,
  readme: `通过自建的 [muse2api](https://github.com/czg86389-hub/muse2api) 桥接入 Meta Muse：图片走 Muse Image，视频走 Muse Video（约 10 秒、720P、自带声音）。
 \n 地址填桥服务，默认 http://127.0.0.1:18610/v1；密钥是桥的 MUSE2API_KEY（以 m2a_ 开头），不是 muse.ai 的账号密码。
 \n 桥靠 muse.ai 的账号 Cookie 驱动网页，Cookie 约两天过期，需要在桥的运维面板重新导号；muse.ai 前端改版也会让调用失败。这是非官方链路，请用小号并自行评估条款风险。
 \n 生成结果带 Meta 的 Content Seal 溯源水印，交付前请确认能否接受。成片自带音轨，需要静音或改配音时在后续剪辑环节处理。`,
  rules,
  models: [
    {
      id: "muse-image",
      label: "Muse Image",
      type: "image",
      mode: ["text", "singleImage", "multiReference"],
      imageRatios: ["1:1", "16:9", "9:16", "4:3", "3:4"],
      maxImageCount: 1,
      imageReferenceLimit: 4,
    },
    {
      id: "muse-video",
      label: "Muse Video",
      type: "video",
      mode: ["text", "singleImage"],
      videoRatios: ["16:9", "9:16"],
      durationResolutionMap: [{ duration: [5, 6, 8, 10], resolution: ["720p"] }],
      audio: "optional",
    },
  ] satisfies ProviderModel[],
  async generateImage(request: ImageRequest): Promise<MediaAsset[]> {
    const apiKey = this.config.apiKey?.trim();
    if (!apiKey) throw new Error("请填写 muse2api 桥密钥");
    const baseUrl = resolveBaseUrl(this.config);

    const body: Record<string, unknown> = { model: request.model, prompt: request.prompt, response_format: "url" };
    // Muse 只按画幅生成，不接收像素尺寸；比例直接作为 size 下发。
    if (request.ratio) body.size = request.ratio;
    const images = referenceItems(request.images);
    if (images.length) body.images = images;

    // ACT: 生图实测常在 35 到 70 秒，桥默认 240 秒超时，这里留到 5 分钟。
    const signal = AbortSignal.any([AbortSignal.timeout(5 * 60_000), ...(this.signal ? [this.signal] : [])]);
    const response = await this.tool.fetch(`${baseUrl}/images/generations`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => undefined);
      throw new Error(detail ? this.tool.errorMessage(detail) : `图片生成失败：HTTP ${response.status}`);
    }

    const result = await response.json() as { data?: { url?: unknown; b64_json?: unknown }[] };
    const first = result?.data?.[0];
    if (typeof first?.url === "string" && first.url) return [{ mediaType: "image", type: "url", url: first.url }];
    if (typeof first?.b64_json === "string" && first.b64_json) {
      return [{ mediaType: "image", type: "base64", data: first.b64_json, mimeType: sniffImageMime(first.b64_json) }];
    }
    throw new Error("图片生成未返回结果");
  },
  async generateVideo(request: VideoRequest): Promise<MediaAsset[]> {
    const apiKey = this.config.apiKey?.trim();
    if (!apiKey) throw new Error("请填写 muse2api 桥密钥");
    const baseUrl = resolveBaseUrl(this.config);

    // 桥只有一个 Muse 视频模型，文档示例也不传 model，这里不发送以免上游拒绝未知参数。
    const body: Record<string, unknown> = {
      prompt: request.prompt,
      duration: request.duration ?? 5,
      size: request.ratio || "16:9",
    };
    // 首帧优先；单图模式下按桥的约定把第一张图作为起始画面。
    const references = request.firstFrame ? referenceItems([request.firstFrame]) : referenceItems(request.images);
    if (references.length) body.images = references;

    const signal = AbortSignal.any([AbortSignal.timeout(10 * 60_000), ...(this.signal ? [this.signal] : [])]);
    const submit = async () => {
      const response = await this.tool.fetch(`${baseUrl}/videos`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal,
      });
      if (!response.ok) throw new Error(`提交视频任务失败：HTTP ${response.status}`);
      const data = await response.json() as { id?: unknown; task_id?: unknown };
      const taskId = typeof data?.id === "string" && data.id ? data.id : typeof data?.task_id === "string" ? data.task_id : "";
      if (!taskId) throw new Error("提交视频任务未返回任务 ID");
      return taskId;
    };
    // 复用 videoSubmission 检查点，恢复时继续查询同一任务，避免重复提交。
    const taskId = this.tool.task ? await this.tool.task.run("videoSubmission", submit) : await submit();

    while (true) {
      const response = await this.tool.fetch(`${baseUrl}/videos/${encodeURIComponent(taskId)}`, {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal,
      });
      if (!response.ok) throw new Error(`查询视频任务失败：HTTP ${response.status}`);
      const data = await response.json() as { status?: unknown; result?: { url?: unknown } };
      const status = typeof data?.status === "string" ? data.status : "";
      if (status === "succeeded" || status === "completed") {
        const url = data.result?.url;
        if (typeof url !== "string" || !url) throw new Error("视频生成成功但未返回视频地址");
        return [{ mediaType: "video", type: "url", url }];
      }
      if (status === "failed" || status === "error" || status === "cancelled") throw new Error(this.tool.errorMessage(data) || "视频生成失败");
      await wait(signal, 5000);
    }
  },
} satisfies ProviderDefinition<typeof rules>;
