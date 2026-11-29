import { defineStore } from "pinia";
import { ref } from "vue";
import axios from "axios";
import { useTaskCenterStore } from "./taskCenter";

export type Project = { directory: string; name: string; lastOpenedAt: number; projectId?: string; layout?: "organized" | "legacy"; canvasCount?: number; updatedAt?: number };
type WorkspaceRoot = { directory: string; name: string; workspaceId: string };
type WorkspaceState = { workspace: WorkspaceRoot | null; projects: Project[]; project: Project | null; recoverableProjects?: Project[]; issues: string[] };
const headers = { "x-toonflow-workspace": "1" };

export const useWorkspaceStore = defineStore("workspace", () => {
  const workspaceRoot = ref<WorkspaceRoot | null>(null);
  const project = ref<Project | null>(null);
  const projectList = ref<Project[]>([]);
  const legacyProjects = ref<Project[]>([]);
  const recoverableProjects = ref<Project[]>([]);
  const issues = ref<string[]>([]);
  const startupError = ref("");
  const lastCanvas = ref<{ directory: string; canvasId: string }>();
  let initializing: Promise<void> | undefined;

  function applyState(state: WorkspaceState) {
    workspaceRoot.value = state.workspace;
    projectList.value = state.projects;
    legacyProjects.value = [];
    recoverableProjects.value = state.recoverableProjects ?? [];
    project.value = state.project;
    issues.value = state.issues;
    startupError.value = "";
    useTaskCenterStore().studioDirectory = state.project?.directory ?? "";
  }
  async function refresh() {
    const { data } = await axios.get<{ data: WorkspaceState }>("/api/workspace/state", { headers });
    applyState(data.data);
  }
  function initialize() {
    if (!initializing) initializing = (async () => {
      // 旧版本记录过的项目目录仍可直接作为独立项目打开。
      legacyProjects.value = [...new Map([...legacyProjects.value, ...projectList.value.filter(item => !item.projectId)].map(item => [item.directory, item])).values()];
      try { await refresh(); }
      catch (cause) {
        workspaceRoot.value = null; project.value = null;
        if (projectList.value.length) projectList.value = [];
        startupError.value = axios.isAxiosError(cause) ? cause.response?.data?.message || cause.message : String(cause);
        initializing = undefined;
      }
    })();
    return initializing;
  }
  async function selectWorkspace(directory: string) {
    const { data } = await axios.post<{ data: WorkspaceState }>("/api/workspace/select", { directory }, { headers });
    applyState(data.data);
    initializing = Promise.resolve();
  }
  async function openProject(path: string, previousDirectory = path, signal?: AbortSignal) {
    await initialize();
    const { data } = await axios.post<{ data: Project }>("/api/workspace/openProject", { directory: path }, { headers, signal });
    signal?.throwIfAborted();
    const previous = projectList.value.find(item => item.directory === previousDirectory);
    const opened = previous ? { ...data.data, name: previous.name } : data.data;
    project.value = opened;
    if (import.meta.env.MODE === "browser" && opened.projectId) {
      workspaceRoot.value = { directory: opened.directory, name: opened.name, workspaceId: opened.projectId };
    }
    projectList.value = [opened, ...projectList.value.filter(item => item.directory !== previousDirectory && item.directory !== data.data.directory)];
    useTaskCenterStore().studioDirectory = opened.directory;
    return opened;
  }
  return { workspaceRoot, project, projectList, legacyProjects, recoverableProjects, issues, startupError, lastCanvas, initialize, refresh, selectWorkspace, openProject };
}, { persist: { key: "toonflow.projectList", pick: ["project", "projectList", "legacyProjects", "lastCanvas"] } });
