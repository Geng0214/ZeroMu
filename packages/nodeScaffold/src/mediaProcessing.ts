import type { BrowserFfmpegCommand, BrowserFfmpegFactory, FfprobeData } from "@toonflow/ffmpeg/browser";

export type MediaAction = "trim" | "extractAudio" | "separate" | "speed";
export type MediaInfo = { duration: number; width?: number; height?: number; hasAudio: boolean };

function normalizePath(path: string) {
  if (!path || /[\x00-\x1f]/.test(path) || /^(?:[\\/]|[a-z][a-z\d+.-]*:)/i.test(path) || path.split(/[\\/]/).some(part => !part || part === "." || part === "..")) throw new Error("媒体处理必须使用工作区内的相对路径");
  return path.replaceAll("\\", "/").toLowerCase();
}

async function probe(ffmpeg: BrowserFfmpegFactory, path: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const command = ffmpeg(path);
  const cancel = () => command.kill();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    return await new Promise<FfprobeData>((resolve, reject) => command.ffprobe((error, data) => {
      if (signal.aborted) reject(signal.reason);
      else if (error) reject(error);
      else resolve(data);
    }));
  } finally { signal.removeEventListener("abort", cancel); }
}

export async function readMediaInfo(ffmpeg: BrowserFfmpegFactory, path: string, kind: "video" | "audio", signal: AbortSignal): Promise<MediaInfo> {
  normalizePath(path);
  const data = await probe(ffmpeg, path, signal);
  const stream = data.streams.find(item => item.codec_type === kind && (kind !== "video" || !item.disposition?.attached_pic));
  if (!stream) throw new Error(kind === "video" ? "文件不包含视频画面" : "文件不包含音轨");
  const duration = Number(stream.duration) > 0 ? Number(stream.duration) : Number(data.format.duration);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error("无法读取有效的媒体时长");
  return { duration, width: stream.width, height: stream.height, hasAudio: data.streams.some(item => item.codec_type === "audio") };
}

async function runCommand(command: BrowserFfmpegCommand, signal: AbortSignal) {
  signal.throwIfAborted();
  const cancel = () => command.kill();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    await new Promise<void>((resolve, reject) => {
      command.on("start", () => { if (signal.aborted) command.kill(); });
      command.on("error", error => reject(signal.aborted ? signal.reason : error));
      command.on("end", () => signal.aborted ? reject(signal.reason) : resolve());
      command.run();
    });
  } finally { signal.removeEventListener("abort", cancel); }
}

function validateRange(start: number, end: number, duration: number) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end > duration) throw new Error("截取范围须满足 0 ≤ 开始时间 < 结束时间 ≤ 媒体时长");
}

// ACT: 复用上游本地 FFmpeg 处理；目录创建、唯一文件名和失败清理由面板负责。
export async function processVideo(ffmpeg: BrowserFfmpegFactory, source: string, options: { action: "trim" | "extractAudio" | "separate"; videoPath?: string; audioPath?: string; start: number; end: number }, signal: AbortSignal) {
  const sourcePath = normalizePath(source);
  const needsVideo = options.action !== "extractAudio";
  const needsAudio = options.action !== "trim";
  if (!(["trim", "extractAudio", "separate"] as string[]).includes(options.action) || needsVideo && !options.videoPath || needsAudio && !options.audioPath) throw new Error("视频处理参数不完整");
  const paths = [needsVideo ? options.videoPath : undefined, needsAudio ? options.audioPath : undefined].filter((path): path is string => !!path).map(normalizePath);
  if (paths.includes(sourcePath) || new Set(paths).size !== paths.length) throw new Error("输出文件不能覆盖原视频或彼此覆盖");
  const info = await readMediaInfo(ffmpeg, source, "video", signal);
  if (needsAudio && !info.hasAudio) throw new Error("该视频没有音轨");
  if (options.action === "trim") validateRange(options.start, options.end, info.duration);
  const command = ffmpeg(source);
  if (options.action === "trim") command.seekInput(options.start);
  if (needsAudio) command.output(options.audioPath!).noVideo().audioCodec("aac").audioBitrate(192).format("ipod").outputOptions("-map", "0:a:0", "-movflags", "+faststart");
  if (needsVideo) {
    // ACT: H.264 重编码保证截取精度；奇数边长补齐到偶数，不拉伸源画面。
    command.output(options.videoPath!).videoCodec("libx264").format("mp4").videoFilters("pad=ceil(iw/2)*2:ceil(ih/2)*2")
      .outputOptions("-map", "0:V:0", "-preset", "fast", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart");
    if (options.action === "separate") command.noAudio();
    else command.duration(options.end - options.start).audioCodec("aac").audioBitrate(192).outputOptions("-map", "0:a:0?");
  }
  await runCommand(command, signal);
  if (needsVideo) await readMediaInfo(ffmpeg, options.videoPath!, "video", signal);
  if (needsAudio) await readMediaInfo(ffmpeg, options.audioPath!, "audio", signal);
}

export async function processAudio(ffmpeg: BrowserFfmpegFactory, source: string, options: { action: "trim" | "speed"; outputPath: string; start: number; end: number; speed: number }, signal: AbortSignal) {
  if (normalizePath(source) === normalizePath(options.outputPath)) throw new Error("输出文件不能覆盖原音频");
  if (options.action !== "trim" && options.action !== "speed") throw new Error("未知的音频处理操作");
  const info = await readMediaInfo(ffmpeg, source, "audio", signal);
  if (options.action === "trim") validateRange(options.start, options.end, info.duration);
  else if (!Number.isFinite(options.speed) || options.speed < 0.1 || options.speed > 4) throw new Error("音频速度须在 0.1 至 4 倍之间");
  const command = ffmpeg(source).output(options.outputPath).noVideo().audioCodec("aac").audioBitrate(192).format("ipod").outputOptions("-map", "0:a:0", "-movflags", "+faststart");
  if (options.action === "trim") command.audioFilters(`atrim=start=${options.start}:end=${options.end},asetpts=PTS-STARTPTS`);
  else {
    let tempo = options.speed;
    const filters: string[] = [];
    // ACT: 每级 atempo 保持在 0.5–2 倍，覆盖 0.1–4 倍并保留音高。
    while (tempo < 0.5) { filters.push("atempo=0.5"); tempo /= 0.5; }
    while (tempo > 2) { filters.push("atempo=2"); tempo /= 2; }
    command.audioFilters([...filters, `atempo=${tempo}`]);
  }
  await runCommand(command, signal);
  await readMediaInfo(ffmpeg, options.outputPath, "audio", signal);
}
