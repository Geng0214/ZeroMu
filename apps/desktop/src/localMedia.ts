import { timingSafeEqual } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { mkdtemp, readFile, realpath, rm, stat } from "@toonflow/file";
import { file } from "@toonflow/file/bun";
import { loadLocalMediaModels, localVideoParameters, type LocalMediaModel } from "./localMediaModels";

const requiredFiles = ["executable", "ffmpeg"] as const;
const legacyFiles = ["imageModel", "videoModel", "textEncoder", "vae"] as const;
type LocalMediaConfig = Record<(typeof requiredFiles)[number], string> &
  Partial<Record<(typeof legacyFiles)[number], string>> & { port: number; apiKey: string };
type VideoJob = {
  status: "queued" | "in_progress" | "completed" | "failed";
  content?: ArrayBuffer;
  error?: string;
  expiresAt?: number;
};

const { width: videoWidth, height: videoHeight, resolution: videoResolution, duration: videoDuration, fps: videoFps } = localVideoParameters;
const maxVideoJobs = 8;
const videoRetention = 30 * 60_000;

function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

async function loadConfig(directory: string): Promise<LocalMediaConfig | undefined> {
  const path = join(directory, "localMedia", "config.json");
  const source = await readFile(path, "utf8").catch((cause: NodeJS.ErrnoException) => {
    if (cause.code === "ENOENT") return undefined;
    throw cause;
  });
  if (source === undefined) return;
  let config: LocalMediaConfig;
  try { config = JSON.parse(source) as LocalMediaConfig; }
  catch { throw new Error("本地媒体配置不是有效的 JSON"); }
  if (!config || !Number.isInteger(config.port) || config.port < 1024 || config.port > 65535 ||
    typeof config.apiKey !== "string" || !/^[A-Za-z0-9._~-]{32,400}$/.test(config.apiKey)) {
    throw new Error("本地媒体配置的端口或访问密钥无效");
  }
  for (const field of requiredFiles) {
    const value = config[field];
    if (typeof value !== "string" || !isAbsolute(value) || !(await stat(value).catch(() => null))?.isFile()) {
      throw new Error(`本地媒体配置中的 ${field} 须指向实际存在的绝对文件路径`);
    }
  }
  for (const field of legacyFiles) {
    const value = config[field];
    if (value !== undefined && (typeof value !== "string" || !isAbsolute(value))) {
      throw new Error(`本地媒体配置中的 ${field} 须使用绝对文件路径`);
    }
  }
  return config;
}

async function runCli(executable: string, args: string[], stage: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const child = Bun.spawn([executable, ...args], {
    cwd: dirname(executable), stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true, signal,
  });
  const exitCode = await child.exited;
  signal.throwIfAborted();
  if (exitCode !== 0) throw new Error(`${stage}失败（退出码 ${exitCode}）`);
}

async function temporaryOutput<T>(run: (directory: string) => Promise<T>) {
  const root = await realpath(tmpdir());
  const scratch = await mkdtemp(join(root, "zeromuMedia"));
  try { return await run(scratch); }
  finally {
    try {
      const target = await realpath(scratch);
      if (target === scratch && dirname(target) === root) await rm(target, { recursive: true, force: true });
    } catch (cause) {
      console.error("无法清理本地媒体生成的临时文件", (cause as NodeJS.ErrnoException).code);
    }
  }
}

async function readOutput(path: string, maxBytes: number) {
  const result = await stat(path);
  if (!result.isFile() || result.size < 1 || result.size > maxBytes) throw new Error("本地生成结果为空或超过大小限制");
  return file(path).arrayBuffer();
}

async function generateImage(config: LocalMediaConfig, modelPath: string, prompt: string, signal: AbortSignal) {
  return temporaryOutput(async directory => {
    const output = join(directory, "image.png");
    await runCli(config.executable, ["-M", "img_gen", "-m", modelPath, "-p", prompt,
      "-W", "512", "-H", "512", "--steps", "15", "--cfg-scale", "7", "--sampling-method", "euler", "--backend", "vulkan0", "-o", output,
    ], "本地图片推理", signal);
    return Buffer.from(await readOutput(output, 6 * 1024 * 1024)).toString("base64");
  });
}

async function generateVideo(config: LocalMediaConfig, model: Extract<LocalMediaModel, { type: "video" }>, prompt: string, signal: AbortSignal) {
  return temporaryOutput(async directory => {
    const source = join(directory, "video.webm");
    const output = join(directory, "video.mp4");
    await runCli(config.executable, ["-M", "vid_gen", "--diffusion-model", model.path, "--vae", model.vae, "--t5xxl", model.textEncoder,
      "-p", prompt, "-W", String(videoWidth), "-H", String(videoHeight), "--video-frames", String(videoFps * videoDuration + 1), "--fps", String(videoFps),
      "--steps", "12", "--cfg-scale", "6", "--sampling-method", "euler", "--flow-shift", "8",
      "--backend", "te=cpu,vae=cpu,diffusion=vulkan0", "--max-vram", "vulkan0=4", "--offload-to-cpu", "--vae-tiling",
      "--vae-conv-direct", "--flash-attn", "off,diffusion=on", "-o", source,
    ], "本地视频推理", signal);
    await runCli(config.ffmpeg, ["-nostdin", "-v", "error", "-i", source, "-t", String(videoDuration), "-an",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", output,
    ], "本地视频封装", signal);
    return readOutput(output, 16 * 1024 * 1024);
  });
}

export async function startLocalMedia(directory: string) {
  const config = await loadConfig(directory);
  if (!config) return;
  const { listModels, findModel, addModel } = await loadLocalMediaModels(directory, config);
  const shutdown = new AbortController();
  const authorized = Buffer.from(`Bearer ${config.apiKey}`);
  const jobs = new Map<string, VideoJob>();
  let busy = false;
  function expireJobs() {
    for (const [id, job] of jobs) if (job.expiresAt !== undefined && job.expiresAt <= Date.now()) jobs.delete(id);
  }

  const server = Bun.serve({
    hostname: "127.0.0.1", port: config.port, maxRequestBodySize: 64 * 1024,
    async fetch(request, server) {
      const supplied = Buffer.from(request.headers.get("authorization") ?? "");
      const url = new URL(request.url);
      try {
        if (url.hostname !== "127.0.0.1" || supplied.length !== authorized.length || !timingSafeEqual(supplied, authorized)) fail(401, "本地媒体服务鉴权失败");
        if (request.method === "GET" && url.pathname === "/v1/models") return Response.json({ data: await listModels() });
        if (request.method === "GET") {
          const match = /^\/v1\/videos\/([0-9a-f-]{36})(\/content)?$/.exec(url.pathname);
          if (!match) fail(404, "找不到本地媒体接口");
          expireJobs();
          const job = jobs.get(match[1]!);
          if (!job) fail(404, "本地视频任务不存在、已过期或服务已重启");
          if (!match[2]) return Response.json({ id: match[1], status: job.status, ...(job.error ? { error: { message: job.error } } : {}) });
          if (!job.content) fail(409, job.error ?? "本地视频尚未生成");
          return new Response(job.content, { headers: { "content-type": "video/mp4", "cache-control": "no-store" } });
        }
        const kind = url.pathname === "/v1/images/generations" ? "image" : url.pathname === "/v1/videos" ? "video" : undefined;
        if (request.method !== "POST" || !kind) fail(404, "找不到本地媒体接口");
        const body: Record<string, unknown> | null = await request.json().catch(() => null);
        const prompt = body?.prompt;
        if (!body || typeof prompt !== "string" || !prompt.trim() || prompt.length > 4000 || prompt.includes("\0")) fail(400, "本地生成需要 1 到 4000 字符的提示词");
        if (body.image !== undefined || body.image_tail !== undefined || body.video !== undefined || body.audio !== undefined) fail(400, "当前本地模型只支持文本提示词");
        if (kind === "image") {
          if ((body.n !== undefined && body.n !== 1) ||
            (body.size !== undefined && body.size !== "512x512") || (body.aspect_ratio !== undefined && body.aspect_ratio !== "1:1")) {
            fail(400, "本地生图每次生成一张 512x512 图片");
          }
          const model = await findModel(body.model, "image");
          if (!model) fail(400, "请选择本地生图模型");
          if (busy) fail(429, "本地显卡正在生成，请等待当前任务完成");
          server.timeout(request, 119);
          busy = true;
          try {
            const signal = AbortSignal.any([shutdown.signal, request.signal, AbortSignal.timeout(115_000)]);
            const image = await generateImage(config, model.path, prompt, signal);
            return Response.json({ data: [{ b64_json: image, mime_type: "image/png" }] });
          } finally { busy = false; }
        }
        if ((body.duration !== undefined && body.duration !== videoDuration) ||
          (body.resolution !== undefined && body.resolution !== videoResolution) || (body.aspect_ratio !== undefined && body.aspect_ratio !== "16:9") ||
          (body.generate_audio !== undefined && body.generate_audio !== false) || body.size !== undefined) {
          fail(400, `本地生视频支持 ${videoResolution}、${videoDuration} 秒，无音频`);
        }
        const model = await findModel(body.model, "video");
        if (!model || model.type !== "video") fail(400, "请选择本地视频模型");
        if (busy) fail(429, "本地显卡正在生成，请等待当前任务完成");
        expireJobs();
        // ACT: 最近的有限结果保留给原任务恢复读取，桌面退出后未完成的结果不会跨进程恢复。
        if (jobs.size >= maxVideoJobs) jobs.delete(jobs.keys().next().value!);
        const id = crypto.randomUUID();
        const job: VideoJob = { status: "queued" };
        jobs.set(id, job);
        busy = true;
        void Promise.resolve().then(async () => {
          job.status = "in_progress";
          const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(25 * 60_000)]);
          try {
            job.content = await generateVideo(config, model, prompt, signal);
            job.status = "completed";
          } catch (cause) {
            job.error = cause instanceof Error ? cause.message : "本地视频生成失败";
            job.status = "failed";
          } finally {
            busy = false;
            job.expiresAt = Date.now() + videoRetention;
          }
        });
        return Response.json({ id, status: "queued" });
      } catch (cause) {
        const error = cause as Error & { status?: number };
        return Response.json({ error: { message: error.message || "本地媒体生成失败" } }, { status: error.status ?? 500 });
      }
    },
  });
  const expiry = setInterval(expireJobs, 60_000);
  expiry.unref();
  return {
    apiUrl: server.url.origin,
    apiKey: config.apiKey,
    addModel,
    listModels,
    stop() {
      if (shutdown.signal.aborted) return;
      shutdown.abort(new Error("本地媒体服务已停止"));
      clearInterval(expiry);
      jobs.clear();
      void server.stop(true);
    },
  };
}
