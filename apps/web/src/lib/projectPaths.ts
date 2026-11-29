import axios from "axios";
import useWorkspaceFiles from "./workspaceFiles";

// v4：一个画布一个文件夹（draftContent.json + canvasInfo.json + cover.webp）。
export async function projectLayoutVersion(directory: string) {
  try {
    const layout = await useWorkspaceFiles(directory).readJson<{ zeromuProjectLayout?: number }>("data/layout.json");
    if (layout.zeromuProjectLayout !== 3 && layout.zeromuProjectLayout !== 4 && layout.zeromuProjectLayout !== 5) throw new Error("工作空间目录格式不受支持，请更新客户端");
    return layout.zeromuProjectLayout!;
  } catch (cause) {
    if (!axios.isAxiosError(cause) || cause.response?.status !== 404) throw cause;
  }
  try {
    const layout = await useWorkspaceFiles(directory).readJson<{ zeromuProjectLayout?: number }>("projectData/layout.json");
    return layout.zeromuProjectLayout === 2 ? 2 : 1;
  } catch (cause) {
    if (axios.isAxiosError(cause) && cause.response?.status === 404) return 0;
    throw cause;
  }
}
export async function organizedProject(directory: string) {
  return (await projectLayoutVersion(directory)) > 0;
}
export async function projectCanvasFolder(directory: string) {
  return [1, 3, 4, 5].includes(await projectLayoutVersion(directory)) ? "canvases" : "";
}
export async function folderCanvasLayout(directory: string) {
  return await projectLayoutVersion(directory) >= 4;
}
export async function legacyProjectAssets(directory: string) {
  return await projectLayoutVersion(directory) === 1;
}
export async function projectHistoryPath(directory: string, name: string) {
  const version = await projectLayoutVersion(directory);
  return version >= 3 ? `data/history/${name}` : version > 0 ? `projectData/history/${name}` : name;
}
export async function projectReferencesPath(directory: string) {
  const version = await projectLayoutVersion(directory);
  return version >= 3 ? "assets/studio" : version > 0 ? "references/studio" : "studioReferences";
}
