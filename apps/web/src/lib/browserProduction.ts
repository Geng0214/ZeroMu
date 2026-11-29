import { operationSchema, projectSchema } from "@toonflow/server/production";
import type { ExportRecord, ProductionOperation, ProjectRecord } from "@toonflow/server/production";
import { candidateReferenceState } from "@toonflow/server/production/references";
import { createLocalDirectories, listLocalFiles, readLocalFile, readLocalJson, storageError, writeLocalFile, writeLocalJson } from "./browserStorage";

const recordPath = "data/project.json";
const defaultOutput = { width: 1920, height: 1080, frameRate: 24 };
const canvasContent = "/draftContent.json";
const canvasName = (id: string) => id.replace(/\/draftContent\.json$|\.json$/i, "").split("/").at(-1)!;

async function load(directory: string) {
  try {
    const file = await readLocalJson<unknown>(directory, recordPath);
    return { project: projectSchema.parse(file.value), hash: file.hash };
  } catch (error) {
    if ((error as { status?: number }).status === 404) return null;
    throw error;
  }
}

export async function getBrowserProduction(directory: string) {
  return { project: (await load(directory))?.project ?? null, recoverableVersions: [] };
}

export async function changeBrowserExport(directory: string, id: string, update: (project: ProjectRecord, record?: ExportRecord) => void, revision?: number) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { project, hash } = required((await load(directory)) ?? undefined, "制作记录");
    if (revision !== undefined && project.revision !== revision) throw storageError(409, "制作记录已在其他页面更新");
    const record = project.exports.find(item => item.exportId === id);
    update(project, record);
    project.revision++;
    project.updatedAt = Date.now();
    try {
      await writeLocalJson(directory, recordPath, projectSchema.parse(project), false, hash);
      return project.exports.find(item => item.exportId === id)!;
    } catch (error) {
      if ((error as { status?: number }).status !== 409 || revision !== undefined || attempt === 2) throw error;
    }
  }
  throw storageError(409, "无法更新成片记录");
}

async function videoInfo(blob: Blob) {
  const video = document.createElement("video");
  const url = URL.createObjectURL(blob);
  video.preload = "metadata";
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(storageError(400, "读取视频信息超时")), 6000);
      video.onloadedmetadata = () => { clearTimeout(timer); resolve(); };
      video.onerror = () => { clearTimeout(timer); reject(storageError(400, "浏览器无法读取视频")); };
      video.src = url;
    });
    if (!Number.isFinite(video.duration) || video.duration <= 0) throw storageError(400, "视频缺少有效时长");
    return { duration: video.duration, width: video.videoWidth, height: video.videoHeight, hasVideo: true, hasAudio: true };
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

export async function browserEditContext(directory: string, sequenceId: string) {
  const { project } = required((await load(directory)) ?? undefined, "制作记录");
  const sequence = required(project.sequences.find(item => item.sequenceId === sequenceId && !item.archived), "制作单元");
  const edit = project.edits.find(item => item.sequenceId === sequenceId) ?? null;
  const sources = new Map<string, string>();
  for (const id of sequence.shotIds) {
    const shot = project.shots.find(item => item.shotId === id);
    if (shot?.adoptedCandidateId) sources.set(shot.adoptedCandidateId, id);
  }
  for (const clip of edit?.clips ?? []) sources.set(clip.candidateId, clip.shotId);
  const clips = [];
  const warnings: string[] = [];
  for (const [candidateId, shotId] of sources) {
    const candidate = project.candidates.find(item => item.candidateId === candidateId);
    const version = project.assetVersions.find(item => item.versionId === candidate?.versionId);
    const fileIndex = candidate?.fileIndex ?? version?.files.findIndex(file => file.mimeType.startsWith("video/")) ?? -1;
    const file = version?.files[fileIndex];
    const title = project.shots.find(item => item.shotId === shotId)?.title || "镜头";
    if (!file?.mimeType.startsWith("video/")) { warnings.push(title + "未采用视频"); continue; }
    try {
      const stored = await readLocalFile(directory, file.path);
      if (file.hash !== stored.hash) throw storageError(409, "素材已经变化");
      clips.push({ ...file, versionId: version!.versionId, fileIndex, candidateId, shotId, title, info: await videoInfo(stored.blob) });
    } catch (error) { warnings.push(title + "：" + (error as Error).message); }
  }
  const audio = project.assetVersions.flatMap(version => version.files.flatMap((file, fileIndex) => file.mimeType.startsWith("audio/")
    ? [{ ...file, versionId: version.versionId, fileIndex, name: project.assets.find(asset => asset.assetId === version.assetId)?.name || version.versionId }] : []));
  return { revision: project.revision, sequence, edit, clips, audio, warnings };
}

export async function createBrowserProduction(directory: string, name?: string) {
  const current = await load(directory);
  if (current) return current.project;
  const now = Date.now();
  const project: ProjectRecord = { zeromuProject: true, schemaVersion: 1, projectId: crypto.randomUUID(), name: name?.trim() || directory.split("/").at(-1)!,
    revision: 0, createdAt: now, updatedAt: now, canvases: [], sequences: [], shots: [], assets: [], assetVersions: [], candidates: [],
    adoptionHistory: [], directorBindings: [], directorShots: [], edits: [], exports: [], snapshots: [], storyboardDrafts: [] };
  for (const entry of (await listLocalFiles(directory, "canvases")).filter(item => item.type === "directory")) {
    const id = entry.path + canvasContent;
    try {
      if (await validCanvas(directory, id)) project.canvases.push({ canvasId: id, name: canvasName(id) });
    } catch (error) { if ((error as { status?: number }).status !== 404) throw error; }
  }
  await writeLocalJson(directory, recordPath, projectSchema.parse(project), true);
  return project;
}

async function validCanvas(directory: string, id: string, nodeId?: string) {
  const { value } = await readLocalJson<{ toonflowCanvas?: boolean; nodes?: { id: string }[]; edges?: unknown[] }>(directory, id);
  return !!(value.toonflowCanvas && Array.isArray(value.nodes) && Array.isArray(value.edges) &&
    (!nodeId || value.nodes.some(node => node.id === nodeId)));
}

function required<T>(value: T | undefined, label: string): T {
  if (!value) throw storageError(404, "找不到" + label);
  return value;
}

export async function updateBrowserProduction(directory: string, expectedRevision: unknown, input: unknown) {
  const parsed = operationSchema.safeParse(input);
  if (!parsed.success) throw storageError(400, "制作操作参数无效");
  const operation = parsed.data;
  const { project, hash } = required((await load(directory)) ?? undefined, "制作记录");
  if (project.revision !== expectedRevision) throw storageError(409, "制作记录已在其他页面更新，请先刷新");
  const sequence = (id: string) => required(project.sequences.find(item => item.sequenceId === id && !item.archived), "制作单元");
  const shot = (id: string) => required(project.shots.find(item => item.shotId === id && !item.archived), "镜头");
  const asset = (id: string) => required(project.assets.find(item => item.assetId === id && !item.archived), "素材");
  const version = (id: string) => required(project.assetVersions.find(item => item.versionId === id), "素材版本");
  let resultId: string | undefined;
  switch (operation.type) {
    case "registerCanvas":
      if (!await validCanvas(directory, operation.canvasId)) throw storageError(400, "文件不是有效画布");
      if (!project.canvases.some(item => item.canvasId === operation.canvasId)) project.canvases.push({ canvasId: operation.canvasId, name: operation.name });
      resultId = operation.canvasId;
      break;
    case "addSequence":
      resultId = crypto.randomUUID();
      project.sequences.push({ sequenceId: resultId, name: operation.name, shotIds: [], output: operation.output ?? defaultOutput });
      break;
    case "importEditSources": {
      const prior = project.sequences.find(sequence => project.edits.find(edit => edit.sequenceId === sequence.sequenceId)?.clips.some(clip => {
        const version = project.candidates.find(item => item.candidateId === clip.candidateId)?.versionId;
        return project.assetVersions.find(item => item.versionId === version)?.details.sourceKey === operation.sourceKey;
      }));
      if (prior) return { project, resultId: prior.sequenceId };
      const sources = await Promise.all(operation.sources.map(async item => ({ ...item, info: await videoInfo((await readLocalFile(directory, item.path)).blob) })));
      resultId = crypto.randomUUID();
      const parent = { sequenceId: resultId, name: operation.name, shotIds: [] as string[], output: { width: 1280, height: 720, frameRate: 24 } };
      const edit: ProjectRecord["edits"][number] = { sequenceId: resultId, clips: [], audio: [], subtitles: [], output: parent.output };
      for (const item of sources) {
        const shotId = crypto.randomUUID();
        const assetId = crypto.randomUUID();
        const candidateId = crypto.randomUUID();
        const version = await createVersion(directory, { type: "createAssetVersion", assetId, files: [{ path: item.path, mimeType: item.mimeType }],
          text: item.prompt ?? "", description: "本地画布视频", details: { sourceKey: operation.sourceKey }, source: "import" });
        parent.shotIds.push(shotId);
        project.assets.push({ assetId, name: item.title, kind: "video", versionIds: [version.versionId], activeVersionId: version.versionId });
        project.assetVersions.push(version);
        project.shots.push({ shotId, sequenceId: resultId, title: item.title, story: item.prompt ?? "", dialogue: "",
          expectedDuration: Math.min(item.info.duration, 3600), references: [], candidateIds: [candidateId], adoptedCandidateId: candidateId });
        project.candidates.push({ candidateId, shotId, versionId: version.versionId, fileIndex: 0, createdAt: Date.now(), basis: { references: [], shotReferences: [], unknown: true } });
        project.adoptionHistory.push({ adoptionId: crypto.randomUUID(), shotId, candidateId, createdAt: Date.now() });
        edit.clips.push({ shotId, candidateId, inSeconds: 0, outSeconds: item.info.duration, originalVolume: 1 });
      }
      project.sequences.push(parent);
      project.edits.push(edit);
      break;
    }
    case "saveShot": {
      const parent = sequence(operation.sequenceId);
      const { canvasId, nodeId } = operation.shot;
      if (!!canvasId !== !!nodeId) throw storageError(400, "画布与节点需要一起绑定或解除");
      if (canvasId && nodeId) {
        if (!await validCanvas(directory, canvasId, nodeId)) throw storageError(409, "绑定节点不存在");
        if (project.shots.some(item => !item.archived && item.shotId !== operation.shotId && item.canvasId === canvasId && item.nodeId === nodeId)) {
          throw storageError(409, "此节点已经绑定到其他镜头");
        }
        if (!project.canvases.some(item => item.canvasId === canvasId)) project.canvases.push({ canvasId, name: canvasName(canvasId) });
      }
      if (operation.shotId) {
        const current = shot(operation.shotId);
        if (current.sequenceId !== parent.sequenceId) throw storageError(400, "镜头不属于当前制作单元");
        Object.assign(current, operation.shot, { canvasId, nodeId });
        resultId = current.shotId;
      } else {
        resultId = crypto.randomUUID();
        project.shots.push({ ...operation.shot, sequenceId: parent.sequenceId, shotId: resultId, candidateIds: [] });
        parent.shotIds.push(resultId);
      }
      break;
    }
    case "reorderShots": {
      const parent = sequence(operation.sequenceId);
      if (new Set(operation.shotIds).size !== parent.shotIds.length || operation.shotIds.length !== parent.shotIds.length ||
        operation.shotIds.some(id => !parent.shotIds.includes(id))) throw storageError(400, "镜头排序必须保留全部镜头");
      parent.shotIds = operation.shotIds;
      break;
    }
    case "deleteShot": {
      const current = shot(operation.shotId);
      if (!operation.confirmReferences && (current.references.length || current.candidateIds.length || project.edits.some(edit => edit.clips.some(clip => clip.shotId === current.shotId)))) {
        throw storageError(409, "此镜头还有关联素材或剪辑，确认后才能归档");
      }
      current.archived = true;
      const parent = sequence(current.sequenceId);
      parent.shotIds = parent.shotIds.filter(id => id !== current.shotId);
      for (const edit of project.edits) edit.clips = edit.clips.filter(clip => clip.shotId !== current.shotId);
      break;
    }
    case "createAsset":
      resultId = crypto.randomUUID();
      project.assets.push({ assetId: resultId, kind: operation.kind, name: operation.name, versionIds: [] });
      break;
    case "renameAsset": asset(operation.assetId).name = operation.name; break;
    case "createAssetVersion": {
      const target = asset(operation.assetId);
      if (operation.parentVersionId && version(operation.parentVersionId).assetId !== target.assetId) throw storageError(400, "父版本不属于这个素材");
      const item = await createVersion(directory, operation);
      project.assetVersions.push(item);
      target.versionIds.push(item.versionId);
      target.activeVersionId = resultId = item.versionId;
      break;
    }
    case "addCandidate": {
      const current = shot(operation.shotId);
      const source = version(operation.versionId);
      const fileIndex = operation.fileIndex ?? source.files.findIndex(file => /^(image|video|audio)\//.test(file.mimeType));
      if (!source.files[fileIndex] || (await readLocalFile(directory, source.files[fileIndex]!.path)).hash !== source.files[fileIndex]!.hash) {
        throw storageError(409, "候选素材文件缺失或已经变化");
      }
      resultId = crypto.randomUUID();
      project.candidates.push({ candidateId: resultId, shotId: current.shotId, versionId: source.versionId, fileIndex,
        taskId: operation.taskId, parentCandidateId: operation.parentCandidateId, createdAt: Date.now(),
        basis: { ...operation.basis, shotReferences: structuredClone(current.references) } });
      current.candidateIds.push(resultId);
      break;
    }
    case "adoptCandidate": case "undoAdoption": {
      const current = shot(operation.shotId);
      const prior = operation.type === "undoAdoption" ? project.adoptionHistory.findLast(item => item.shotId === current.shotId) : undefined;
      if (operation.type === "undoAdoption" && (!prior || prior.adoptionId !== operation.adoptionId || prior.undoOfAdoptionId || prior.candidateId !== current.adoptedCandidateId)) {
        throw storageError(409, "镜头采用状态已变化");
      }
      const next = operation.type === "adoptCandidate" ? operation.candidateId : prior?.previousCandidateId;
      if (next) {
        const item = required(project.candidates.find(candidate => candidate.shotId === current.shotId && candidate.candidateId === next), "候选");
        if (candidateReferenceState(current, item) === "changed" && !operation.confirmReferenceChanges) throw storageError(409, "请确认使用旧参考依据");
        for (const file of version(item.versionId).files) {
          if ((await readLocalFile(directory, file.path)).hash !== file.hash) throw storageError(409, "候选素材文件已经变化");
        }
      }
      if (current.adoptedCandidateId !== next) project.adoptionHistory.push({ adoptionId: crypto.randomUUID(), shotId: current.shotId,
        candidateId: next, previousCandidateId: current.adoptedCandidateId, undoOfAdoptionId: prior?.adoptionId, createdAt: Date.now() });
      current.adoptedCandidateId = resultId = next;
      break;
    }
    case "saveEdit": {
      sequence(operation.edit.sequenceId);
      for (const clip of operation.edit.clips) {
        if (shot(clip.shotId).sequenceId !== operation.edit.sequenceId || !project.candidates.some(item => item.shotId === clip.shotId && item.candidateId === clip.candidateId)) {
          throw storageError(409, "剪辑引用的镜头素材不属于当前制作单元");
        }
      }
      const index = project.edits.findIndex(item => item.sequenceId === operation.edit.sequenceId);
      if (index < 0) project.edits.push(operation.edit); else project.edits[index] = operation.edit;
      break;
    }
    case "snapshot": {
      resultId = crypto.randomUUID();
      const path = "data/backups/snapshot" + resultId + ".json";
      await createLocalDirectories(directory, ["data", "data/backups"]);
      await writeLocalJson(directory, path, project, true);
      project.snapshots.push({ snapshotId: resultId, name: operation.name, revision: project.revision, createdAt: Date.now(), path });
      break;
    }
    default: throw storageError(501, "此制作操作尚未接入浏览器运行时");
  }
  project.revision++;
  project.updatedAt = Date.now();
  await writeLocalJson(directory, recordPath, projectSchema.parse(project), false, hash);
  return { project, resultId };
}

async function createVersion(directory: string, operation: Extract<ProductionOperation, { type: "createAssetVersion" }>) {
  const versionId = crypto.randomUUID();
  const folder = "assets/production/" + versionId;
  await createLocalDirectories(directory, ["assets", "assets/production", folder]);
  const files: ProjectRecord["assetVersions"][number]["files"] = [];
  for (const source of operation.files) {
    const item = await readLocalFile(directory, source.path);
    const path = folder + "/" + String(files.length + 1) + "-" + source.path.split("/").at(-1);
    await writeLocalFile(directory, path, item.blob, true);
    files.push({ path, view: source.view, mimeType: source.mimeType, hash: item.hash });
  }
  const { text, description, details, assetId, parentVersionId, source, taskId } = operation;
  const encoded = JSON.stringify({ files: files.map(({ path, ...file }) => file), text, description, details });
  const contentHash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(encoded))), byte => byte.toString(16).padStart(2, "0")).join("");
  return { versionId, assetId, parentVersionId, source, taskId, contentHash, files, text, description, details, createdAt: Date.now() };
}
