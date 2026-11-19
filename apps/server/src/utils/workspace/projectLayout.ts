import { existsSync, readFileSync } from "@toonflow/file";
import { join } from "node:path";

export function projectLayoutVersion(directory: string) {
  const compactPath = join(directory, "data", "layout.json");
  if (existsSync(compactPath)) {
    const version = JSON.parse(readFileSync(compactPath, "utf8")).zeromuProjectLayout;
    if (version !== 3) throw new Error("工作空间目录格式不受支持，请保留原文件并更新客户端");
    return 3;
  }
  const path = join(directory, "projectData", "layout.json");
  if (!existsSync(path)) return 0;
  try {
    const version = JSON.parse(readFileSync(path, "utf8")).zeromuProjectLayout;
    return version === 2 ? 2 : 1;
  } catch { return 1; }
}

export function hasProjectLayout(directory: string) {
  return projectLayoutVersion(directory) > 0;
}

export function projectCanvasFolder(directory: string) {
  return [1, 3].includes(projectLayoutVersion(directory)) ? "canvases" : "";
}

// 旧格式保留原路径；新格式集中到 canvases、assets、data。
export function projectPath(directory: string, path: string) {
  const version = projectLayoutVersion(directory);
  if (!version) return path;
  if (version === 3) {
    const prefixes: Record<string, string> = {
      "zeromuWorkspace.json": "data/workspace.json",
      "zeromuProject.json": "data/project.json",
      "projectImportState.json": "data/importState.json",
      projectData: "data",
      "library/files": "assets/library",
      "library/metadata.json": "data/assetMetadata.json",
      promptLibrary: "data/promptLibrary",
      studioDrafts: "data/drafts",
      studioReferences: "assets/studio",
      projectBackups: "data/backups",
      productionTasks: "data/tasks",
      productionBatches: "data/tasks/batches",
      productionTransfers: "data/history/transfers",
      productionImageEdits: "data/history/imageEdits",
      productionTemplateInputs: "data/history/templateInputs",
      productionLibraryImports: "data/history/libraryImports",
      productionExports: "data/exports",
      projectImports: "data/cache/imports",
      zeromuTrash: "data/trash",
      ".agent": "data/agent",
      skill: "data/skills",
      tools: "data/tools",
      "AGENTS.md": "data/agents.md",
    };
    const prefix = Object.keys(prefixes).find(prefix => path === prefix || path.startsWith(`${prefix}/`));
    return prefix ? prefixes[prefix] + path.slice(prefix.length) : path;
  }
  const prefixes: Record<string, string> = {
    "assets/production": "references/versions",
    "assets/transfers": "references/transfers",
    studioDrafts: "projectData/drafts",
    studioReferences: "references/studio",
    projectBackups: "projectData/backups",
    productionTasks: "projectData/tasks",
    productionBatches: "projectData/tasks/batches",
    productionTransfers: "projectData/history/transfers",
    productionImageEdits: "projectData/history/imageEdits",
    productionTemplateInputs: "projectData/history/templateInputs",
    productionLibraryImports: "projectData/history/libraryImports",
    productionExports: "exports",
    projectImports: "projectData/cache/imports",
  };
  const prefix = Object.keys(prefixes).find(prefix => path === prefix || path.startsWith(`${prefix}/`));
  return prefix ? prefixes[prefix] + path.slice(prefix.length) : path;
}
