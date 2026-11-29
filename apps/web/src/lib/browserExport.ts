import { browserEditContext, changeBrowserExport, getBrowserProduction } from "./browserProduction";
import { createLocalDirectories, localDigest, readLocalFile, storageError, writeLocalFile } from "./browserStorage";

const active = new Map<string, { controller: AbortController; progress: number; phase: string }>();
const jobKey = (directory: string, id: string) => JSON.stringify([directory, id]);
const recorderTypes = ["video/mp4;codecs=avc1.42001f,mp4a.40.2", "video/mp4"];

function waitMedia(element: HTMLMediaElement, event: string, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const done = (error?: unknown) => {
      clearTimeout(timer);
      element.removeEventListener(event, ready);
      element.removeEventListener("error", fail);
      signal.removeEventListener("abort", abort);
      if (error) reject(error); else resolve();
    };
    const ready = () => done();
    const fail = () => done(new Error("浏览器无法读取此媒体"));
    const abort = () => done(signal.reason);
    const timer = setTimeout(() => done(new Error("读取媒体超时")), 8000);
    element.addEventListener(event, ready, { once: true });
    element.addEventListener("error", fail, { once: true });
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

export async function startBrowserExport(directory: string, sequenceId: string, revision: number, exportId: string) {
  if (!/^[a-f\d-]{36}$/i.test(exportId)) throw storageError(400, "导出编号无效");
  if (typeof MediaRecorder === "undefined") throw storageError(501, "当前浏览器无法导出 MP4");
  const mime = recorderTypes.find(item => MediaRecorder.isTypeSupported(item));
  if (!mime) throw storageError(501, "此浏览器未提供 MP4 编码");
  const editContext = await browserEditContext(directory, sequenceId);
  const { edit } = editContext;
  if (!edit?.clips.length) throw storageError(400, "请先保存包含片段的剪辑");
  const sources = edit.clips.map(clip => {
    const source = editContext.clips.find(item => item.shotId === clip.shotId && item.candidateId === clip.candidateId);
    if (!source || clip.outSeconds <= clip.inSeconds || clip.outSeconds > source.info.duration + 0.01) throw storageError(409, "请检查片段素材和入点出点");
    return { ...clip, path: source.path };
  });
  const total = sources.reduce((sum, clip) => sum + clip.outSeconds - clip.inSeconds, 0);
  if (total > 180 || edit.output.width * edit.output.height > 1920 * 1080 || edit.output.frameRate > 60 || edit.audio.length > 16) {
    throw storageError(400, "浏览器成片最多 3 分钟、1080P、60 帧和 16 条外加音轨");
  }
  const key = jobKey(directory, exportId);
  if (active.has(key)) return { exportId };
  const job = { controller: new AbortController(), progress: 0, phase: "正在导出" };
  active.set(key, job);
  try {
    await changeBrowserExport(directory, exportId, (project, prior) => {
      if (prior) throw storageError(409, "此导出编号已使用");
      project.exports.push({ exportId, edit, status: "pending", createdAt: Date.now() });
    }, revision);
  } catch (error) { active.delete(key); throw error; }

  void (async () => {
    const urls: string[] = [];
    const elements: HTMLMediaElement[] = [];
    const audioContext = new AudioContext();
    const signal = job.controller.signal;
    let recorder: MediaRecorder | undefined;
    let capture: MediaStream | undefined;
    try {
      const screen = document.createElement("canvas");
      screen.width = edit.output.width;
      screen.height = edit.output.height;
      const drawing = screen.getContext("2d");
      if (!drawing) throw new Error("无法创建本地成片画面");
      const audioDestination = audioContext.createMediaStreamDestination();
      const makeMedia = async (path: string, kind: "audio" | "video", volume: number) => {
        const file = await readLocalFile(directory, path);
        const element = document.createElement(kind);
        element.preload = "auto";
        const url = URL.createObjectURL(file.blob);
        elements.push(element);
        urls.push(url);
        const ready = waitMedia(element, "loadeddata", signal);
        element.src = url;
        await ready;
        const gain = audioContext.createGain();
        gain.gain.value = volume;
        audioContext.createMediaElementSource(element).connect(gain).connect(audioDestination);
        return element;
      };
      const overlay = await Promise.all(edit.audio.map(async track => {
        const source = editContext.audio.find(item => item.fileIndex === (track.fileIndex ?? 0) && item.versionId === track.versionId);
        if (!source) throw new Error("找不到外加音轨");
        return { ...track, element: await makeMedia(source.path, "audio", track.volume), started: false };
      }));
      const videos = await Promise.all(sources.map(clip => makeMedia(clip.path, "video", clip.originalVolume ?? 1) as Promise<HTMLVideoElement>));
      await audioContext.resume();
      signal.throwIfAborted();
      capture = screen.captureStream(edit.output.frameRate);
      for (const track of audioDestination.stream.getAudioTracks()) capture.addTrack(track);
      const chunks: Blob[] = [];
      recorder = new MediaRecorder(capture, { mimeType: mime, videoBitsPerSecond: 3_000_000 });
      const stopped = new Promise<Blob>((resolve, reject) => {
        recorder!.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
        recorder!.onerror = () => reject(new Error("浏览器编码中断"));
        recorder!.onstop = () => resolve(new Blob(chunks, { type: "video/mp4" }));
      });
      void stopped.catch(() => {});
      let elapsed = 0;
      for (const [index, clip] of sources.entries()) {
        const video = videos[index]!;
        if (clip.inSeconds > 0) {
          const seeked = waitMedia(video, "seeked", signal);
          video.currentTime = clip.inSeconds;
          await seeked;
        }
        if (recorder.state === "inactive") recorder.start(1000);
        await video.play();
        await new Promise<void>((resolve, reject) => {
          let frame = 0;
          const abort = () => { cancelAnimationFrame(frame); reject(signal.reason); };
          signal.addEventListener("abort", abort, { once: true });
          const draw = () => {
            if (signal.aborted) { abort(); return; }
            const time = elapsed + Math.max(0, video.currentTime - clip.inSeconds);
            drawing.fillStyle = "#000";
            drawing.fillRect(0, 0, screen.width, screen.height);
            const scale = Math.min(screen.width / video.videoWidth, screen.height / video.videoHeight);
            const width = video.videoWidth * scale;
            const height = video.videoHeight * scale;
            drawing.drawImage(video, (screen.width - width) / 2, (screen.height - height) / 2, width, height);
            const subtitle = edit.subtitles.find(item => item.startSeconds <= time && item.endSeconds > time);
            if (subtitle) {
              drawing.font = "bold " + Math.max(14, screen.height * .045) + "px sans-serif";
              drawing.textAlign = "center";
              drawing.fillStyle = "#fff";
              drawing.strokeStyle = "#111";
              drawing.lineWidth = 4;
              for (const [line, content] of subtitle.text.split("\n").slice(0, 4).entries()) {
                const y = screen.height * (.90 - line * .055);
                drawing.strokeText(content, screen.width / 2, y, screen.width * .9);
                drawing.fillText(content, screen.width / 2, y, screen.width * .9);
              }
            }
            for (const track of overlay) if (!track.started && time >= track.offsetSeconds) {
              track.started = true;
              void track.element.play().catch(error => { cancelAnimationFrame(frame); reject(error); });
            }
            job.progress = Math.min(99, Math.floor(100 * time / total));
            if (video.currentTime >= clip.outSeconds || video.ended) {
              signal.removeEventListener("abort", abort);
              resolve();
            } else frame = requestAnimationFrame(draw);
          };
          draw();
        });
        video.pause();
        elapsed += clip.outSeconds - clip.inSeconds;
      }
      recorder.stop();
      const blob = await stopped;
      if (!blob.size) throw new Error("浏览器未返回 MP4 数据");
      signal.throwIfAborted();
      job.phase = "正在本地保存";
      await createLocalDirectories(directory, ["data", "data/exports"]);
      const path = "data/exports/" + exportId + ".mp4";
      const outputHash = await localDigest(blob);
      await writeLocalFile(directory, path, blob, true);
      await changeBrowserExport(directory, exportId, (_project, item) => {
        if (!item) throw storageError(404, "找不到导出记录");
        Object.assign(item, { status: "completed", path, actualDuration: total, outputHash });
      });
    } catch (error) {
      await changeBrowserExport(directory, exportId, (_project, item) => {
        if (item) { item.status = "failed"; item.error = signal.aborted ? "已取消导出" : (error as Error).message; }
      }).catch(() => {});
    } finally {
      if (recorder && recorder.state !== "inactive") recorder.stop();
      capture?.getTracks().forEach(track => track.stop());
      for (const element of elements) { element.pause(); element.removeAttribute("src"); element.load(); }
      urls.forEach(url => URL.revokeObjectURL(url));
      await audioContext.close().catch(() => {});
      active.delete(key);
    }
  })();
  return { exportId };
}

export async function listBrowserExports(directory: string) {
  return ((await getBrowserProduction(directory)).project?.exports ?? []).map(item => {
    const job = active.get(jobKey(directory, item.exportId));
    const interrupted = item.status === "pending" && !job && Date.now() - item.createdAt > 5 * 60_000;
    return { ...item, ...(interrupted ? { status: "failed", error: "浏览器已中断此导出" } : {}), progress: job?.progress ?? (item.status === "completed" ? 100 : 0), phase: job?.phase || item.status };
  });
}

export function cancelBrowserExport(directory: string, id: string) {
  const job = active.get(jobKey(directory, id));
  if (!job || job.phase === "正在本地保存") throw storageError(409, "此导出已经结束或正在保存");
  job.controller.abort(new Error("已取消导出"));
  return { exportId: id };
}
