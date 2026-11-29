import { folderCanvasLayout, projectCanvasFolder } from './projectPaths';
import { useWorkspaceStore } from '@/stores/workspace';

export function canvasProjects() {
  const workspace = useWorkspaceStore();
  const projects = [...workspace.projectList, ...(workspace.project ? [workspace.project] : [])];
  return [...new Map(projects.map(project => [project.directory, project])).values()];
}
// 画布容器与是否启用 v4 文件夹画布，一次布局读取同时返回，避免调用方读两次 layout。
export async function canvasLayout(directory: string) {
  return { folder: await projectCanvasFolder(directory), folderCanvas: await folderCanvasLayout(directory) };
}
export async function ensureCanvasDirectory(): Promise<string> {
  const workspace = useWorkspaceStore();
  await workspace.initialize();
  if (!workspace.project) {
    const { default: router } = await import('@/router');
    await router.push({ path: '/home' });
    throw new Error('请先打开工作空间');
  }
  return workspace.project.directory;
}
