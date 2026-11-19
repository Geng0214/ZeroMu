<template>
  <div class="cinematicHome">
    <section class="openingScene" aria-roledescription="轮播" aria-label="零幕创作灵感" @mouseenter="hovering = true; stopCarousel()" @mouseleave="hovering = false; startCarousel()" @focusin="focused = true; stopCarousel()" @focusout="leaveCarousel">
      <div v-for="(scene, index) in scenes" :key="scene.title" class="sceneSlide" :class="{ active: activeScene === index }" :aria-hidden="activeScene !== index">
        <img class="sceneImage" :src="scene.image" :alt="activeScene === index ? scene.alt : ''" :fetchpriority="index === 0 ? 'high' : 'auto'" />
      </div>
      <div class="sceneShade"></div>
      <div class="sceneTopline"><span>ZEROMU ORIGINAL</span><span>A NEW STORY BEGINS</span></div>
      <div class="sceneContent">
        <transition name="storyText" mode="out-in">
          <div :key="activeScene" class="storyContent" aria-live="off">
            <p class="sceneEyebrow"><span></span>{{ scenes[activeScene]!.eyebrow }}</p>
            <h1 id="cinemaTitle">{{ scenes[activeScene]!.title }}<br />{{ scenes[activeScene]!.subtitle }}</h1>
            <p class="sceneDescription">{{ scenes[activeScene]!.description }}<br />{{ scenes[activeScene]!.detail }}</p>
            <div class="sceneActions">
              <router-link class="primaryAction" to="/canvas"><icon-layout-grid :size="19" />进入画布<icon-arrow-up-right :size="18" /></router-link>
            </div>
          </div>
        </transition>
      </div>
      <div class="sceneFooter">
        <span>EST. 2025 · MADE FOR STORYTELLERS</span>
        <div class="sceneControls" aria-label="选择轮播画面">
          <button type="button" :aria-label="paused ? '继续自动轮播' : '暂停自动轮播'" :aria-pressed="paused" @click="paused = !paused; startCarousel()"><icon-player-play v-if="paused" :size="15" /><icon-player-pause v-else :size="15" /></button>
          <button v-for="(scene, index) in scenes" :key="scene.title" type="button" :class="{ active: activeScene === index }" :aria-label="`第 ${index + 1} 幕：${scene.title}${scene.subtitle}`" :aria-pressed="activeScene === index" @click="selectScene(index)"><span>{{ String(index + 1).padStart(2, "0") }}</span><i></i></button>
        </div>
      </div>
    </section>

    <section class="chapterSection" aria-labelledby="chapterTitle">
      <header class="sectionHeader"><div><span class="sectionNumber">01 — CREATE</span><h2 id="chapterTitle">每一种想象，都有它的表达。</h2></div><span class="sectionNote">选择你的创作方式</span></header>
      <div class="chapterGrid">
        <router-link v-for="item in creationModes" :key="item.path" class="chapterCard" :to="item.path">
          <span class="chapterIcon"><component :is="item.icon" :size="23" :strokeWidth="1.4" /></span>
          <div><h3>{{ item.title }}</h3><p>{{ item.description }}</p></div>
          <icon-arrow-up-right class="chapterArrow" :size="19" />
        </router-link>
      </div>
    </section>

    <footer class="cinemaFooter">
      <span>从零开始，创造第一幕。</span>
      <div class="footerActions">
        <button type="button" @click="emit('openAbout')"><icon-info-circle :size="16" />关于零幕</button>
      </div>
    </footer>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import { IconArrowUpRight, IconInfoCircle, IconLayoutGrid, IconMicrophone, IconPlayerPause, IconPlayerPlay, IconVideo } from "@tabler/icons-vue";
import mountainScene from "./assets/mountainScene.png";
import cityScene from "./assets/cityScene.png";

const emit = defineEmits<{ openAbout: [] }>();
const scenes = [
  { image: mountainScene, alt: "群山、河流与暮光中的创作者", eyebrow: "你的下一幕，正在发生", title: "让想象，", subtitle: "成为第一幕。", description: "从一个念头，到有血有肉的世界。", detail: "故事、画面与声音，在这里相遇。" },
  { image: cityScene, alt: "雨夜都市灯光下撑伞的行人", eyebrow: "城市的另一面，等待被发现", title: "让故事，", subtitle: "在夜色中发生。", description: "一束灯光，也可以是一切的开始。", detail: "把未曾说出的想象，变成眼前的世界。" },
];
const activeScene = ref(0);
const reducedMotion = ref(false);
const paused = ref(false);
const hovering = ref(false);
const focused = ref(false);
let carouselTimer: ReturnType<typeof setInterval> | undefined;
let motionQuery: MediaQueryList | undefined;

function stopCarousel() { if (carouselTimer) clearInterval(carouselTimer); carouselTimer = undefined; }
function startCarousel() {
  stopCarousel();
  if (reducedMotion.value || document.hidden || paused.value || hovering.value || focused.value) return;
  carouselTimer = setInterval(() => { activeScene.value = (activeScene.value + 1) % scenes.length; }, 7000);
}
function leaveCarousel(event: FocusEvent) {
  if (event.relatedTarget instanceof Node && (event.currentTarget as HTMLElement).contains(event.relatedTarget)) return;
  focused.value = false;
  startCarousel();
}
function selectScene(index: number) { activeScene.value = index; startCarousel(); }
function updateMotion() { reducedMotion.value = motionQuery?.matches ?? false; startCarousel(); }
onMounted(() => {
  motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  motionQuery.addEventListener("change", updateMotion);
  document.addEventListener("visibilitychange", startCarousel);
  updateMotion();
});
onBeforeUnmount(() => {
  stopCarousel();
  motionQuery?.removeEventListener("change", updateMotion);
  document.removeEventListener("visibilitychange", startCarousel);
});
const creationModes = [
  { title: "无限画布", description: "让故事自由生长", path: "/canvas", icon: IconLayoutGrid },
  { title: "技能仓库", description: "管理创作技能", path: "/skills", icon: IconVideo },
  { title: "我的素材", description: "整理创作素材", path: "/assets", icon: IconMicrophone },
];
</script>

<style lang="scss" scoped>
.cinematicHome {
  --cinemaAccent: #e5b76d;
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  padding: 0;
  color: var(--indexText);
  background: var(--indexBg);

  button, a { -webkit-tap-highlight-color: transparent; }
  button { font: inherit; }
  button:focus-visible, a:focus-visible { outline: 2px solid var(--cinemaAccent); outline-offset: 5px; }
}

.openingScene {
  position: relative;
  display: grid;
  flex: 1;
  grid-template-rows: auto minmax(0, 1fr) auto;
  min-height: 320px;
  overflow: hidden;
  isolation: isolate;
  border-radius: 3px;
  color: #f7f2e9;
  background: #182321;
}

.sceneSlide { position: absolute; z-index: -2; inset: 0; opacity: 0; transition: opacity 1.1s ease; &.active { opacity: 1; } }
.sceneImage { display: block; width: 100%; height: 100%; object-fit: cover; object-position: center 52%; }
.sceneShade { position: absolute; z-index: -1; inset: 0; background: linear-gradient(90deg, rgb(8 15 15 / 85%) 0%, rgb(8 15 15 / 43%) 46%, rgb(8 15 15 / 5%) 75%), linear-gradient(0deg, rgb(6 12 12 / 68%), transparent 42%, rgb(6 12 12 / 28%)); pointer-events: none; }
.sceneTopline { display: flex; justify-content: space-between; padding: clamp(10px, 1.8dvh, 22px) 30px; font-size: 9px; letter-spacing: .22em; opacity: .72; }
.sceneContent { display: flex; align-items: center; padding: clamp(8px, 1.6dvh, 20px) clamp(24px, 4vw, 72px); }
.storyContent { min-width: 0; }
.sceneEyebrow { display: flex; align-items: center; gap: 10px; margin: 0 0 clamp(10px, 1.6dvh, 20px); color: #ecd4a9; font-size: 12px; letter-spacing: .12em; }
.sceneEyebrow span { width: 24px; height: 1px; background: var(--cinemaAccent); }
.sceneContent h1 { margin: 0; font-family: "Songti SC", "Noto Serif SC", SimSun, serif; font-size: clamp(32px, min(5vw, 7dvh), 76px); font-weight: 500; line-height: 1.2; letter-spacing: .06em; text-shadow: 0 2px 25px rgb(0 0 0 / 16%); }
.sceneDescription { margin: clamp(10px, 1.8dvh, 22px) 0 clamp(14px, 2.2dvh, 28px); color: rgb(247 242 233 / 82%); font-size: clamp(12px, 1.5dvh, 14px); line-height: 1.7; letter-spacing: .04em; }
.sceneActions { display: flex; align-items: center; gap: 28px; a { text-decoration: none; } }
.primaryAction { display: flex; align-items: center; gap: 10px; min-height: 44px; padding: clamp(10px, 1.5dvh, 14px) 19px; border: 1px solid #e9c285; border-radius: 2px; color: #22261f; background: #e9c285; cursor: pointer; font-size: 14px; font-weight: 600; transition: background .2s, transform .2s; }
.primaryAction svg:last-child { margin-left: 15px; }
.primaryAction:hover { background: #f2d39f; transform: translateY(-2px); }
.primaryAction:active { transform: translateY(0); }
.sceneFooter { display: flex; align-items: center; justify-content: space-between; padding: 0 30px clamp(8px, 1.5dvh, 20px); font-size: 8px; letter-spacing: .18em; opacity: .9; }
.sceneControls { display: flex; align-items: center; gap: 14px; }
.sceneControls button { display: flex; align-items: center; gap: 8px; padding: 7px 0; border: 0; color: rgb(255 255 255 / 58%); background: transparent; cursor: pointer; font-size: 10px; }
.sceneControls i { display: block; width: 0; height: 1px; background: #f7f2e9; transition: width .3s; }
.sceneControls button.active { color: #f7f2e9; }
.sceneControls button.active i { width: 32px; }
.storyText-enter-active, .storyText-leave-active { transition: opacity .35s ease, transform .35s ease; }
.storyText-enter-from { opacity: 0; transform: translateY(8px); }
.storyText-leave-to { opacity: 0; transform: translateY(-5px); }

.chapterSection { flex-shrink: 0; padding: clamp(12px, 2.4dvh, 28px) 0 clamp(10px, 1.6dvh, 20px); }
.sectionHeader { display: flex; align-items: flex-end; justify-content: space-between; gap: 20px; margin-bottom: clamp(10px, 1.5dvh, 18px); }
.sectionNumber { color: var(--indexMuted); font-size: 9px; letter-spacing: .16em; }
.sectionHeader h2 { margin: 6px 0 0; font-family: "Songti SC", SimSun, serif; font-size: clamp(18px, 2.3dvh, 22px); font-weight: 500; letter-spacing: .04em; }
.sectionNote { color: var(--indexMuted); font-size: 11px; }
.chapterGrid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); border-block: 1px solid var(--indexLine); }
.chapterCard { position: relative; display: flex; min-height: 0; flex-direction: column; justify-content: space-between; gap: clamp(8px, 1.5dvh, 18px); padding: clamp(12px, 1.8dvh, 22px) 20px; color: var(--indexText); text-decoration: none; transition: background .2s; }
.chapterCard + .chapterCard { border-left: 1px solid var(--indexLine); }
.chapterCard:hover { background: var(--indexSurface); }
.chapterIcon { color: var(--indexAccent); }
.chapterCard h3 { margin: 0 0 7px; font-size: 14px; font-weight: 600; }
.chapterCard p { margin: 0; color: var(--indexMuted); font-size: 11px; }
.chapterArrow { position: absolute; top: clamp(12px, 1.8dvh, 22px); right: 18px; color: var(--indexMuted); transition: transform .2s, color .2s; }
.chapterCard:hover .chapterArrow { color: var(--indexAccent); transform: translate(2px, -2px); }
.cinemaFooter { display: flex; flex-shrink: 0; align-items: center; justify-content: space-between; gap: 20px; padding: clamp(6px, 1dvh, 14px) 0; border-top: 1px solid var(--indexLine); color: var(--indexMuted); font-size: 11px; }
.footerActions { display: flex; align-items: center; gap: 24px; }
.cinemaFooter button { display: flex; align-items: center; gap: 7px; padding: 7px 0; border: 0; color: var(--indexMuted); background: none; cursor: pointer; font-size: 11px; }
.cinemaFooter button:hover { color: var(--indexText); }

@media (max-width: 600px) {
  .chapterGrid { grid-template-columns: repeat(2, 1fr); }
  .chapterCard:last-child { grid-column: 1 / -1; border-left: 0; border-top: 1px solid var(--indexLine); }
}

@media (max-width: 600px) {
  .openingScene { min-height: 260px; }
  .sceneImage { object-position: 64% center; }
  .sceneShade { background: linear-gradient(90deg, rgb(8 15 15 / 78%), rgb(8 15 15 / 20%)), linear-gradient(0deg, rgb(6 12 12 / 72%), transparent 60%); }
  .sceneTopline { padding: 10px 20px; font-size: 8px; }
  .sceneTopline span:last-child { display: none; }
  .sceneContent { padding: 8px 24px; }
  .sceneContent h1 { font-size: clamp(30px, 4.5dvh, 37px); }
  .sceneDescription { margin: 8px 0 10px; }
  .sceneActions { gap: 20px; }
  .sceneFooter { padding: 0 20px 8px; }
  .sceneFooter > span:first-child { max-width: 145px; line-height: 1.6; }
  .sceneControls { gap: 10px; }
  .sectionHeader { align-items: flex-start; }
  .sectionHeader h2 { font-size: 17px; line-height: 1.5; }
  .sectionNote { display: none; }
  .chapterCard { flex-direction: row; align-items: center; justify-content: flex-start; gap: 10px; padding: 12px; h3 { font-size: 13px; margin-bottom: 4px; } .chapterArrow { display: none; } }
  .chapterCard p { line-height: 1.5; }
  .cinemaFooter { align-items: flex-start; }
  .footerActions { flex-shrink: 0; gap: 14px; }
  .cinemaFooter button { font-size: 10px; }
}

@media (max-height: 700px) {
  .cinematicHome {
    .chapterSection { padding: 12px 0 8px; .sectionHeader { margin-bottom: 8px; } }
    .cinemaFooter { padding-block: 6px; }
  }
}

@media (prefers-reduced-motion: reduce) {
  .sceneSlide, .storyText-enter-active, .storyText-leave-active, .sceneControls i, .primaryAction, .chapterCard, .chapterArrow { transition: none; }
}
</style>
