<template>
  <header class="appHeader" :class="{ lightHeader: light, compactHeader: compact }">
    <router-link class="headerBrand" to="/home" aria-label="零幕首页" :aria-current="route.path === '/home' ? 'page' : undefined">
      <span class="brandMark" aria-hidden="true"><span :style="{ maskImage: `url(${logoUrl})` }"></span></span>
      <strong>零幕</strong>
    </router-link>
    <nav v-if="!compact" class="headerNavigation" aria-label="主导航">
      <router-link v-for="item in navigation" :key="item.path" :to="item.path" :class="{ active: route.path === item.path }" :aria-current="route.path === item.path ? 'page' : undefined">
        <component :is="item.icon" :size="17" :strokeWidth="1.7" aria-hidden="true" />
        <span>{{ item.label }}</span>
      </router-link>
    </nav>
    <button v-if="compact" type="button" class="projectLocation" :class="{ browserFolder: browserMode }" :disabled="openingWorkspace" :aria-busy="openingWorkspace" :title="workspace.workspaceRoot ? '切换工作空间：' + (browserMode ? workspace.workspaceRoot.name : workspace.workspaceRoot.directory) : workspacePrompt" :aria-label="workspace.workspaceRoot ? '工作空间：' + workspace.workspaceRoot.name + '，点击切换' : workspacePrompt" @click="chooseWorkspace">
      <icon-folders :size="17" aria-hidden="true" />
      <span class="workspaceIdentity"><span class="workspaceLabel">工作空间</span><span class="workspaceName">{{ openingWorkspace && browserMode ? (openingFolder ? '正在打开文件夹…' : '等待浏览器授权…') : workspace.workspaceRoot?.name || (browserMode ? workspacePrompt : '点击选择') }}</span></span>
      <icon-chevron-down class="workspaceChevron" :size="14" aria-hidden="true" />
    </button>
    <div class="headerActions">
      <button type="button" class="updateNotesButton" title="更新记录" aria-label="更新记录" @click="openUpdateNotes">
        <icon-refresh :size="18" :strokeWidth="1.7" aria-hidden="true" />
        <span>更新</span>
      </button>
      <button v-if="!compact" type="button" aria-label="模型配置" title="模型配置" @click="emit('settings', 'mediaChannel')"><icon-adjustments-horizontal :size="18" :strokeWidth="1.7" /></button>
      <button type="button" aria-label="设置" title="设置" @click="emit('settings', 'ui')"><icon-settings :size="18" :strokeWidth="1.7" /></button>
      <button type="button" :disabled="themeChanging" :aria-label="light ? '切换幕黑夜间主题' : '切换护眼日间主题'" :title="light ? '切换幕黑夜间主题' : '切换护眼日间主题'" @click="toggleTheme"><icon-moon v-if="light" :size="18" :strokeWidth="1.7" /><icon-sun v-else :size="18" :strokeWidth="1.7" /></button>
    </div>
    <p v-if="browserMode && folderFeedback" class="folderFeedback" role="alert">{{ folderFeedback }}</p>
    <workspacePicker v-if="compact" ref="workspaceDirectoryPicker" hideTrigger />
  </header>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { isAxiosError } from 'axios';
import { useWorkspaceStore } from '@/stores/workspace';
import { ElMessage } from 'element-plus';
import { useRoute } from 'vue-router';
import { IconLayoutGrid, IconFolders, IconChevronDown, IconPuzzle, IconAdjustmentsHorizontal, IconSettings, IconMoon, IconSun, IconRefresh } from '@tabler/icons-vue';
import logoUrl from '@toonflow/assets/zeromuIcon.png';
import { saveSettings } from '@/stores/settings';
import transitionTheme from '@/lib/themeTransition';
import { openUpdateNotes } from '@/stores/updateNotes';
import workspacePicker from '@/pages/home/workspacePicker.vue';

const props = defineProps<{ light: boolean; compact?: boolean }>();
const emit = defineEmits<{ settings: [panel: string] }>();
const themeChanging = ref(false);
const workspace = useWorkspaceStore();
const browserMode = import.meta.env.MODE === "browser";
const workspacePrompt = browserMode ? '选择本地文件夹' : '选择工作空间';
const route = useRoute();
const openingWorkspace = ref(false);
const openingFolder = ref(false);
const folderFeedback = ref('');
const workspaceDirectoryPicker = ref<InstanceType<typeof workspacePicker>>();
async function chooseWorkspace() {
  const picker = workspaceDirectoryPicker.value;
  if (openingWorkspace.value || !picker) return;
  openingWorkspace.value = true;
  folderFeedback.value = '';
  try {
    const directory = await picker.chooseDirectory();
    if (!directory || workspaceDirectoryPicker.value !== picker) return;
    if (!browserMode && directory === workspace.workspaceRoot?.directory) return;
    openingFolder.value = true;
    await workspace.selectWorkspace(directory);
    if (browserMode) ElMessage.success(`已连接「${workspace.workspaceRoot?.name}」`);
  } catch (error) {
    const message = (isAxiosError<{ message?: string }>(error) && error.response?.data?.message) || (error instanceof Error ? error.message : '无法切换工作空间，请重试');
    if (browserMode) folderFeedback.value = message;
    else ElMessage.error(message);
  } finally { openingFolder.value = false; openingWorkspace.value = false; }
}
const navigation = [
  { path: '/canvas', label: '无限画布', icon: IconLayoutGrid },
  { path: '/skills', label: '技能仓库', icon: IconPuzzle },
  { path: '/assets', label: '我的资产', icon: IconFolders },
];
async function toggleTheme(event: MouseEvent) {
  if (themeChanging.value) return;
  themeChanging.value = true;
  const next = props.light ? 'dark' : 'light';
  const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect();
  const point = event.detail ? { x: event.clientX, y: event.clientY } : { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
  try {
    await transitionTheme(async () => {
      await saveSettings(() => ({ homeTheme: next }));
    }, point);
  } catch { ElMessage.error('外观保存失败，请重试'); }
  finally { themeChanging.value = false; }
}
</script>

<style scoped lang="scss">
.appHeader {
  --headerBg: var(--ui-darkBg);
  --headerText: var(--ui-darkText);
  --headerMuted: var(--ui-darkMuted);
  --headerLine: var(--ui-darkBorder);
  --headerHover: var(--ui-darkRaised);
  box-sizing: border-box;
  flex: 0 0 auto;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: clamp(12px, 2vw, 24px);
  width: 100%;
  min-height: 64px;
  padding: 0 var(--app-gutter);
  border-bottom: 1px solid var(--headerLine);
  background: var(--headerBg);
  color: var(--headerText);
  &.lightHeader { --headerBg: var(--ui-lightBg); --headerText: var(--ui-lightText); --headerMuted: var(--ui-lightMuted); --headerLine: var(--ui-lightBorder); --headerHover: var(--ui-lightRaised); }
  a, button { -webkit-tap-highlight-color: transparent; }
  a:focus-visible, button:focus-visible { outline: 2px solid var(--headerText); outline-offset: -4px; }
  .headerBrand {
    justify-self: start; display: inline-flex; align-items: center; gap: 10px; height: 44px; text-decoration: none; color: var(--headerText); border-radius: calc(var(--ui-radius, 8px) * 0.75);
    .brandMark { box-sizing: border-box; display: grid; place-items: center; width: 32px; height: 32px;
      span { width: 25px; height: 25px; background: currentColor; mask-size: contain; mask-position: center; mask-repeat: no-repeat; }
    }
    strong { font-size: 18px; font-weight: 600; line-height: 1; letter-spacing: .02em; white-space: nowrap; }
  }
  .projectLocation {
    display: inline-flex; align-items: center; justify-self: start; gap: 8px; min-width: 0; max-width: min(360px, 100%); min-height: 36px; padding: 0 12px; border: 0; border-left: 1px solid var(--headerLine); background: transparent; color: var(--headerText); font: inherit; cursor: pointer;
    > svg { flex-shrink: 0; color: var(--indexAccent); }
    .workspaceIdentity { display: flex; align-items: baseline; gap: 9px; min-width: 0;
      .workspaceLabel { flex-shrink: 0; color: var(--headerMuted); font-size: 12px; line-height: 1.4; white-space: nowrap; }
      .workspaceName { overflow: hidden; font-size: 13px; font-weight: 500; line-height: 1.4; text-overflow: ellipsis; white-space: nowrap; }
    }
    .workspaceChevron { color: var(--headerMuted); }
    &:hover:not(:disabled) { background: var(--headerHover); }
    &:disabled { cursor: wait; opacity: .6; }
  }
  .headerNavigation {
    display: flex; align-items: stretch; align-self: stretch; justify-self: center; width: max-content; max-width: 100%; min-width: 0; gap: 6px; margin: 0; overflow-x: auto; overscroll-behavior-x: contain; scrollbar-width: thin;
    &::-webkit-scrollbar { display: none; }
    a { position: relative; display: inline-flex; align-items: center; justify-content: center; gap: 7px; flex-shrink: 0; padding: 0 12px; font-size: 13px; font-weight: 400; line-height: 1; color: var(--headerMuted); text-decoration: none; white-space: nowrap;
      svg { flex-shrink: 0; }
      &::after { content: ''; position: absolute; left: 12px; right: 12px; bottom: 0; height: 2px; background: transparent; }
      &:hover, &.active { color: var(--headerText); }
      &.active::after { background: var(--headerText); }
    }
  }
  .headerActions { display: flex; align-items: center; justify-self: end; gap: 4px;
    button:not(.updateNotesButton) { box-sizing: border-box; display: grid; place-items: center; width: 36px; height: 36px; padding: 0; border: 0; border-radius: calc(var(--ui-radius, 8px) * 0.75); background: transparent; color: var(--headerMuted); cursor: pointer;
      &:hover { background: var(--headerHover); color: var(--headerText); }
      &:disabled { cursor: wait; }
    }
    .updateNotesButton { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 36px; padding: 0 10px; border: 1px solid var(--headerLine); border-radius: calc(var(--ui-radius, 8px) * 0.75); background: transparent; color: var(--headerText); font: inherit; font-size: 12px; cursor: pointer;
      &:hover { background: var(--headerHover); }
      @media (pointer: coarse) { min-height: 44px; }
    }
  }
  @media (max-width: 1100px) {
    .headerNavigation { gap: 0; a { padding-inline: 8px; &::after { left: 8px; right: 8px; } } }
  }
  @media (max-width: 900px) {
    grid-template-columns: minmax(0, 1fr) auto; grid-template-rows: 52px 44px; gap: 0 16px;
    .headerNavigation { grid-column: 1 / -1; grid-row: 2; justify-self: center; max-width: 100%; }
    .headerActions { grid-column: 2; grid-row: 1; }
  }
  @media (max-width: 600px) {
    .headerNavigation { justify-self: stretch; width: 100%; gap: 2px; a { padding-inline: 10px; &::after { left: 10px; right: 10px; } } }
    .headerActions button:not(.updateNotesButton) { width: 40px; height: 44px; }
  }
  @media (pointer: coarse) { .headerActions button:not(.updateNotesButton) { width: 44px; height: 44px; } }
  &.compactHeader {
    --headerBg: var(--indexBg); --headerText: var(--indexText); --headerMuted: var(--indexMuted); --headerLine: var(--indexLine); --headerHover: var(--indexRaised);
    grid-template-columns: auto minmax(0, 1fr) auto;
    grid-template-rows: auto;
    min-height: 56px;
    padding: 0 24px;
    gap: 16px;
    .headerBrand { gap: 8px; strong { font-size: 17px; } .brandMark { width: 28px; height: 28px; span { width: 23px; height: 23px; } } }
    .projectLocation { grid-column: 2; grid-row: 1; }
    .headerActions { grid-column: 3; grid-row: 1; }
    .folderFeedback { grid-column: 1 / -1; margin: -6px 0 12px; font-size: 13px; line-height: 1.5; color: var(--headerText); overflow-wrap: anywhere; }
    @media (max-width: 600px) { padding-inline: 16px; gap: 10px; .projectLocation { gap: 6px; padding-inline: 7px; .workspaceChevron { display: none; } .workspaceIdentity { .workspaceLabel { color: var(--headerText); font-size: 11px; } .workspaceName { display: none; } } } }
    @media (max-width: 600px) { .projectLocation.browserFolder .workspaceIdentity { .workspaceLabel { display: none; } .workspaceName { display: block; } } }
    @media (max-width: 360px) { padding-inline: 12px; gap: 8px; .projectLocation > svg { display: none; } }
  }
}
</style>
