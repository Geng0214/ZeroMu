import { createHash } from "node:crypto";
import { basename, extname, isAbsolute, join, normalize } from "node:path";
import { open, readFile, realpath, stat, writeAtomic } from "@toonflow/file";

export const localVideoParameters = { width: 256, height: 144, resolution: "144P", duration: 1, fps: 8 };
export type LocalModelInput = { type: "image" | "video"; path: string; textEncoder?: string; vae?: string };
type LocalImageModel = { id: string; label: string; type: "image"; path: string };
type LocalVideoModel = { id: string; label: string; type: "video"; path: string; textEncoder: string; vae: string };
export type LocalMediaModel = LocalImageModel | LocalVideoModel;
type LegacyPaths = { imageModel?: string; videoModel?: string; textEncoder?: string; vae?: string };

const maxHeaderBytes = 16 * 1024 * 1024;
const maxLocalModels = 128;

function invalid(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
}

function isLocalPath(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 4096 || value.includes("\0") || !isAbsolute(value)) return false;
  // ACT: 仅接受本机绝对路径；Windows 的网络共享和设备命名空间不参与模型选择。
  return process.platform === "win32" ? /^[a-z]:[\\/]/i.test(value) : !value.startsWith("//");
}

function verify(condition: unknown): asserts condition {
  if (!condition) throw new Error("无效或不受支持的模型文件头");
}

function tensorShapes(buffer: Buffer, fileSize: number, extension: string): Map<string, number[]> {
  const tensors = new Map<string, number[]>();
  if (extension === ".safetensors") {
    const length = Number(buffer.readBigUInt64LE(0));
    verify(length > 0 && length + 8 <= buffer.length && length + 8 < fileSize);
    const header: unknown = JSON.parse(buffer.toString("utf8", 8, length + 8));
    verify(header && typeof header === "object" && !Array.isArray(header));
    for (const [name, tensor] of Object.entries(header)) {
      if (name === "__metadata__") continue;
      const { shape, data_offsets: offsets, dtype } = tensor ?? {};
      verify(typeof dtype === "string" && Array.isArray(shape) && shape.length <= 8 && shape.every(dimension => Number.isSafeInteger(dimension) && dimension >= 0));
      verify(Array.isArray(offsets) && offsets.length === 2 && offsets.every(Number.isSafeInteger) && offsets[0] >= 0 && offsets[1] >= offsets[0] && offsets[1] + length + 8 <= fileSize);
      tensors.set(name, shape);
    }
    return tensors;
  }

  verify(buffer.toString("ascii", 0, 4) === "GGUF");
  let offset = 4;
  function u32() { const value = buffer.readUInt32LE(offset); offset += 4; return value; }
  function u64() {
    const value = Number(buffer.readBigUInt64LE(offset));
    offset += 8;
    verify(Number.isSafeInteger(value));
    return value;
  }
  function advance(length: number) { offset += length; verify(Number.isSafeInteger(offset) && offset <= buffer.length); }
  function name() {
    const length = u64();
    verify(length > 0 && length <= 4096);
    const start = offset;
    advance(length);
    return buffer.toString("utf8", start, offset);
  }
  const sizes = [1, 1, 2, 2, 4, 4, 4, 1, 0, 0, 8, 8, 8];
  function skipValue(type: number) {
    if (type === 8) { advance(u64()); return; }
    const width = sizes[type];
    verify(width);
    advance(width);
  }
  const version = u32(), tensorCount = u64(), metadataCount = u64();
  verify((version === 2 || version === 3) && tensorCount > 0 && tensorCount <= 20000 && metadataCount <= 1024);
  let alignment = 32;
  for (let index = 0; index < metadataCount; index++) {
    const key = name();
    const type = u32();
    if (key === "general.alignment" && type === 4) {
      alignment = u32();
      verify(alignment > 0 && alignment <= 4096);
    } else if (type === 9) {
      const itemType = u32(), count = u64();
      if (itemType === 8) {
        verify(count <= 2000000 && count * 8 <= buffer.length - offset);
        for (let item = 0; item < count; item++) skipValue(itemType);
      } else {
        const width = sizes[itemType];
        verify(width);
        advance(width * count);
      }
    } else skipValue(type);
  }
  let maxOffset = 0;
  for (let index = 0; index < tensorCount; index++) {
    const key = name(), dimensions = u32();
    verify(dimensions > 0 && dimensions <= 4 && !tensors.has(key));
    const shape = Array.from({ length: dimensions }, u64);
    verify(shape.every(value => value > 0));
    u32();
    maxOffset = Math.max(maxOffset, u64());
    tensors.set(key, shape);
  }
  verify(Math.ceil(offset / alignment) * alignment + maxOffset < fileSize);
  return tensors;
}

function matchesShape(tensors: Map<string, number[]>, suffix: string, ...shape: number[]) {
  for (const [name, dimensions] of tensors) {
    if ((name === suffix || name.endsWith("." + suffix)) && dimensions.length === shape.length &&
      dimensions.every((value, index) => value === shape[index])) return true;
  }
  return false;
}

async function modelFile(value: unknown, role: "image" | "video" | "textEncoder" | "vae"): Promise<string> {
  const label = { image: "Stable Diffusion 1.5 完整权重", video: "Wan 2.1 1.3B 文生视频权重", textEncoder: "UMT5 XXL 文本编码器", vae: "Wan 2.1 VAE" }[role];
  if (!isLocalPath(value)) invalid(`请选择本机的 ${label} 文件`);
  const path = await realpath(value).catch(() => undefined);
  if (!path || !isLocalPath(path)) invalid(`无法读取所选的 ${label} 文件`);
  const extension = extname(path).toLowerCase();
  if (extension !== ".safetensors" && (extension !== ".gguf" || role === "image" || role === "vae")) invalid(`${label}的文件格式不受支持`);
  try {
    // ACT: 仅解析有界文件头的关键张量形状，用于识别当前推理预设；不读取整个权重。
    const info = await stat(path);
    verify(info.isFile() && info.size >= 24);
    const handle = await open(path, "r");
    try {
      const header = Buffer.allocUnsafe(Math.min(info.size, maxHeaderBytes));
      const { bytesRead } = await handle.read(header, 0, header.length, 0);
      const tensors = tensorShapes(header.subarray(0, bytesRead), info.size, extension);
      const matches = {
        image: () => matchesShape(tensors, "input_blocks.0.0.weight", 320, 4, 3, 3) &&
          matchesShape(tensors, "middle_block.1.transformer_blocks.0.attn2.to_k.weight", 1280, 768) &&
          matchesShape(tensors, "cond_stage_model.transformer.text_model.embeddings.token_embedding.weight", 49408, 768) &&
          matchesShape(tensors, "first_stage_model.decoder.conv_in.weight", 512, 4, 3, 3),
        video: () => matchesShape(tensors, "blocks.0.self_attn.q.weight", 1536, 1536) &&
          matchesShape(tensors, "blocks.29.self_attn.q.weight", 1536, 1536) &&
          (extension === ".gguf" ? matchesShape(tensors, "patch_embedding.weight", 2, 2, 1, 24576) :
            matchesShape(tensors, "patch_embedding.weight", 1536, 16, 1, 2, 2)),
        textEncoder: () => extension === ".gguf" ? matchesShape(tensors, "enc.blk.0.attn_q.weight", 4096, 4096) &&
          matchesShape(tensors, "token_embd.weight", 4096, 256384) :
          matchesShape(tensors, "encoder.block.0.layer.0.SelfAttention.q.weight", 4096, 4096) &&
          (matchesShape(tensors, "shared.weight", 256384, 4096) || matchesShape(tensors, "encoder.embed_tokens.weight", 256384, 4096)),
        vae: () => matchesShape(tensors, "encoder.conv1.weight", 96, 3, 3, 3, 3) &&
          matchesShape(tensors, "decoder.conv1.weight", 384, 16, 3, 3, 3),
      }[role]();
      verify(matches);
    } finally { await handle.close(); }
  } catch { invalid(`所选文件不是可用的 ${label}`); }
  return path;
}

function modelInfo(model: LocalMediaModel) {
  const { id, label, type } = model;
  return type === "image" ?
    { id, label, type, mode: ["text"], imageSizes: ["512x512"], imageRatios: ["1:1"], maxImageCount: 1 } :
    { id, label, type, mode: ["text"], videoRatios: ["16:9"], audio: false,
      durationResolutionMap: [{ duration: [localVideoParameters.duration], resolution: [localVideoParameters.resolution] }] };
}

async function ready(model: LocalMediaModel) {
  const paths = model.type === "image" ? [model.path] : [model.path, model.textEncoder, model.vae];
  return (await Promise.all(paths.map(path => stat(path).then(info => info.isFile(), () => false)))).every(Boolean);
}

function modelKey(model: Omit<LocalImageModel, "id" | "label"> | Omit<LocalVideoModel, "id" | "label">) {
  const paths = model.type === "image" ? [model.path] : [model.path, model.textEncoder, model.vae];
  return JSON.stringify([model.type, ...paths.map(path => process.platform === "win32" ? normalize(path).toLowerCase() : normalize(path))]);
}

export async function loadLocalMediaModels(directory: string, defaults: LegacyPaths) {
  const registryPath = join(directory, "localMedia", "models.json");
  async function legacyPath(value: unknown) {
    if (!isLocalPath(value)) return;
    const path = await realpath(value).catch(() => value);
    return isLocalPath(path) ? path : undefined;
  }
  const [imageModel, videoModel, textEncoder, vae] = await Promise.all([
    legacyPath(defaults.imageModel), legacyPath(defaults.videoModel), legacyPath(defaults.textEncoder), legacyPath(defaults.vae),
  ]);
  const legacy: LocalMediaModel[] = [];
  if (imageModel) legacy.push({ id: "sd15Local", label: "Stable Diffusion 1.5（本地）", type: "image", path: imageModel });
  if (videoModel && textEncoder && vae) legacy.push({
    id: "wan21Local", label: "Wan 2.1（本地）", type: "video", path: videoModel, textEncoder, vae,
  });
  const raw = await readFile(registryPath, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return "[]";
  });
  const restored: unknown = JSON.parse(raw);
  if (!Array.isArray(restored) || restored.length > maxLocalModels || !restored.every(model =>
    model && typeof model.id === "string" && /^local(?:Image|Video)[a-f0-9]{24}$/.test(model.id) &&
    typeof model.label === "string" && !!model.label && model.label.length <= 200 &&
    isLocalPath(model.path) && (model.type === "image" || (model.type === "video" && isLocalPath(model.textEncoder) && isLocalPath(model.vae))))) {
    throw new Error("本地模型登记文件格式无效");
  }
  let registered = restored as LocalMediaModel[];
  let queue = Promise.resolve();
  return {
    async findModel(id: unknown, type: LocalMediaModel["type"]) {
      if (typeof id !== "string") return;
      const model = [...legacy, ...registered].find(model => model.id === id && model.type === type);
      if (!model || !await ready(model)) invalid("所选本地模型不存在或权重文件已移动");
      return model;
    },
    async listModels() {
      return (await Promise.all([...legacy, ...registered].map(async model => await ready(model) ? modelInfo(model) : undefined)))
        .filter(model => model !== undefined);
    },
    addModel(input: LocalModelInput) {
      const work = queue.then(async () => {
        if (input.type !== "image" && input.type !== "video") invalid("请选择生图或视频模型");
        const path = await modelFile(input.path, input.type);
        const files = input.type === "image" ? { type: "image" as const, path } : {
          type: "video" as const, path,
          textEncoder: await modelFile(input.textEncoder ?? defaults.textEncoder, "textEncoder"),
          vae: await modelFile(input.vae ?? defaults.vae, "vae"),
        };
        const key = modelKey(files);
        const existing = [...legacy, ...registered].find(model => modelKey(model) === key);
        if (existing) return modelInfo(existing);
        if (registered.length >= maxLocalModels) invalid(`最多可登记 ${maxLocalModels} 个本地模型`, 409);
        const stem = basename(path, extname(path)).trim();
        const id = `local${files.type === "image" ? "Image" : "Video"}${createHash("sha256").update(key).digest("hex").slice(0, 24)}`;
        const model = { ...files, id, label: `${stem.slice(0, 190) || labelFor(files.type)}（本地）` };
        const next = [...registered, model];
        await writeAtomic(registryPath, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
        registered = next;
        return modelInfo(model);
      });
      queue = work.then(() => undefined, () => undefined);
      return work;
    },
  };
}

function labelFor(type: "image" | "video") { return type === "image" ? "生图模型" : "视频模型"; }
