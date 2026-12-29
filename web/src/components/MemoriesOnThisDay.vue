<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import ArtFrame from "./ArtFrame.vue";
import { fetchMemoriesYears, fetchSettings, type MemoriesYear, type Photo } from "../api";

/**
 * 照片墙上的「那年今日」横排卡片：往年今天通过的照片按年分组，一年一张小卡片，
 * 卡片封面与全屏幻灯片都按装裱指令渲染画框、装饰与题字配文。
 */

const years = ref<MemoriesYear[]>([]);
const dateKey = ref("");
const loaded = ref(false);

const thumbUrl = (id: number): string => `/api/assets/${id}/image?size=thumbnail`;
const previewUrl = (id: number): string => `/api/assets/${id}/image?size=preview`;

const dateLabel = computed(() => {
  const [m, d] = dateKey.value.split("-");
  if (!m || !d) return "";
  return `${Number(m)} 月 ${Number(d)} 日`;
});
const totalCount = computed(() => years.value.reduce((sum, y) => sum + y.count, 0));

const cards = computed(() =>
  years.value.map((y) => {
    const photos = y.photos ?? [];
    return {
      y,
      cover: photos.find((p) => p.id === y.coverId) ?? photos[0] ?? null,
    };
  })
);

function takenLabel(p: Photo): string {
  const s = p.takenAt;
  if (!s) return "";
  const t = Date.parse(s);
  if (Number.isNaN(t)) return s.slice(0, 10);
  return new Date(t).toLocaleDateString("zh-CN", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

/* ---------------- 幻灯片 ---------------- */

const intervalSec = ref(4);
const slideMs = computed(() => Math.max(2, intervalSec.value) * 1000);

const viewerYear = ref<MemoriesYear | null>(null);
const slideIndex = ref(0);
const playing = ref(false);
const playTick = ref(0);
let playTimer: number | undefined;

const slides = computed<Photo[]>(() => viewerYear.value?.photos ?? []);
const currentPhoto = computed<Photo | null>(() => slides.value[slideIndex.value] ?? null);
const currentId = computed(() => currentPhoto.value?.id ?? null);

function open(y: MemoriesYear): void {
  viewerYear.value = y;
  slideIndex.value = 0;
  playing.value = false;
  play();
}

function close(): void {
  stop();
  viewerYear.value = null;
}

function step(d: number): void {
  const n = slides.value.length;
  if (n === 0) return;
  slideIndex.value = (slideIndex.value + d + n) % n;
}

function schedule(): void {
  window.clearTimeout(playTimer);
  playTick.value++;
  playTimer = window.setTimeout(() => {
    step(1);
    if (playing.value) schedule();
  }, slideMs.value);
}

function play(): void {
  if (playing.value || slides.value.length === 0) return;
  playing.value = true;
  schedule();
}

function stop(): void {
  playing.value = false;
  window.clearTimeout(playTimer);
}

function togglePlay(): void {
  if (playing.value) stop();
  else play();
}

function prev(): void {
  stop();
  step(-1);
}

function next(): void {
  stop();
  step(1);
}

function onKey(e: KeyboardEvent): void {
  if (!viewerYear.value) return;
  if (e.key === "Escape") close();
  else if (e.key === "ArrowLeft") prev();
  else if (e.key === "ArrowRight") next();
  else if (e.key === " " || e.code === "Space") {
    e.preventDefault();
    togglePlay();
  } else return;
  e.preventDefault();
}

/* 触摸 / 鼠标左右滑动切换 */
let pointerStartX: number | null = null;

function onPointerDown(e: PointerEvent): void {
  if ((e.target as HTMLElement).closest("button")) return;
  pointerStartX = e.clientX;
}

function onPointerUp(e: PointerEvent): void {
  if (pointerStartX == null) return;
  const dx = e.clientX - pointerStartX;
  pointerStartX = null;
  if (Math.abs(dx) < 48) return;
  if (dx < 0) next();
  else prev();
}

/** 预载相邻几张，切换更顺 */
watch([slideIndex, viewerYear], () => {
  const n = slides.value.length;
  if (n === 0) return;
  for (const d of [-1, 1, 2]) {
    const p = slides.value[(slideIndex.value + d + n) % n];
    if (p) {
      const img = new Image();
      img.src = p.imageUrl;
    }
  }
});

/** 打开幻灯片时锁住底层页面滚动 */
let prevOverflow = "";
watch(viewerYear, (y) => {
  if (y) {
    prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
  } else {
    document.body.style.overflow = prevOverflow;
  }
});

onMounted(async () => {
  fetchSettings()
    .then((s) => {
      if (s.memorySlideSec) intervalSec.value = s.memorySlideSec;
    })
    .catch(() => {});
  try {
    const r = await fetchMemoriesYears();
    years.value = r.years;
    dateKey.value = r.date;
  } catch {
    /* 静默失败：那年今日只是附加模块，不阻塞照片墙 */
  } finally {
    loaded.value = true;
  }
  window.addEventListener("keydown", onKey);
});

onBeforeUnmount(() => {
  stop();
  document.body.style.overflow = prevOverflow;
  window.removeEventListener("keydown", onKey);
});
</script>

<template>
  <section v-if="loaded && years.length" class="otd card">
    <header class="otd-head">
      <div class="otd-title">
        <span class="otd-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24">
            <rect x="3.5" y="5" width="17" height="15" rx="3" />
            <path d="M3.5 9.5h17M8 3.5v3M16 3.5v3M12 13v4M9.5 14.5h5" />
          </svg>
        </span>
        <h2>那年今日</h2>
        <span class="hint">{{ dateLabel }} · 往年今天通过的照片</span>
      </div>
      <span class="otd-total">共 {{ totalCount }} 张回忆</span>
    </header>

    <div class="otd-row">
      <button
        v-for="c in cards"
        :key="c.y.year"
        class="otd-card"
        :title="`${c.y.year} 年的今天 · ${c.y.count} 张`"
        @click="open(c.y)"
      >
        <div class="otd-media">
          <ArtFrame
            v-if="c.cover?.instruction"
            :photo="c.cover"
            size="thumbnail"
            fit="contain"
          />
          <img v-else :src="thumbUrl(c.y.coverId)" :alt="`${c.y.year} 年的今天`" loading="lazy" />
        </div>
        <span class="otd-shade" aria-hidden="true" />
        <span class="otd-label">
          <b>{{ c.y.year }}</b>
          <i>{{ c.y.count }} 张</i>
        </span>
        <span class="otd-play" aria-hidden="true">
          <svg viewBox="0 0 24 24"><path d="M9 6.5v11l9-5.5z" fill="currentColor" /></svg>
        </span>
      </button>
    </div>

    <Teleport to="body">
      <Transition name="viewer">
        <div
          v-if="viewerYear"
          class="otd-viewer"
          role="dialog"
          aria-modal="true"
          :aria-label="`${viewerYear.year} 年的今天`"
          @click.self="close"
          @pointerdown="onPointerDown"
          @pointerup="onPointerUp"
        >
          <Transition name="viewer-bg">
            <div
              v-if="currentId != null"
              :key="currentId"
              class="viewer-bg"
              :style="{ backgroundImage: `url(${previewUrl(currentId)})` }"
            />
          </Transition>
          <div class="viewer-shade" aria-hidden="true" />

          <header class="viewer-top">
            <div class="viewer-meta">
              <span class="viewer-year">{{ viewerYear.year }}</span>
              <span class="viewer-title">年的今天</span>
              <span class="viewer-counter">{{ slideIndex + 1 }} / {{ slides.length }}</span>
            </div>
            <span class="viewer-spacer" />
            <button class="viewer-btn" :aria-label="playing ? '暂停' : '播放'" @click="togglePlay">
              <svg v-if="playing" viewBox="0 0 24 24"><path d="M8.5 5.5v13M15.5 5.5v13" /></svg>
              <svg v-else viewBox="0 0 24 24">
                <path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="none" />
              </svg>
            </button>
            <button class="viewer-btn" aria-label="关闭" @click="close">
              <svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18" /></svg>
            </button>
          </header>

          <button class="viewer-nav prev" aria-label="上一张" @click="prev">
            <svg viewBox="0 0 24 24"><path d="M15.5 5.5 8 12l7.5 6.5" /></svg>
          </button>

          <div class="viewer-stage" @click.stop="togglePlay">
            <Transition name="slidefade" mode="out-in">
              <div v-if="currentPhoto" :key="currentPhoto.id" class="viewer-art">
                <ArtFrame
                  v-if="currentPhoto.instruction"
                  :photo="currentPhoto"
                  size="preview"
                  eager
                  fit="contain"
                />
                <img
                  v-else
                  class="viewer-img"
                  :src="previewUrl(currentPhoto.id)"
                  alt=""
                  draggable="false"
                />
              </div>
            </Transition>
          </div>

          <button class="viewer-nav next" aria-label="下一张" @click="next">
            <svg viewBox="0 0 24 24"><path d="M8.5 5.5 16 12l-7.5 6.5" /></svg>
          </button>

          <footer class="viewer-foot">
            <div v-if="currentPhoto" class="viewer-caption">
              <span class="viewer-cap-title">
                那年今日<template v-if="dateLabel"> · {{ dateLabel }}</template>
              </span>
              <span v-if="takenLabel(currentPhoto)" class="viewer-cap-sub">
                {{ takenLabel(currentPhoto) }}
                <template v-if="currentPhoto.totalScore != null">
                  · 总分 {{ currentPhoto.totalScore }}
                </template>
              </span>
            </div>
            <div class="viewer-progress">
              <span
                v-if="playing"
                :key="`${viewerYear.year}-${slideIndex}-${playTick}`"
                class="viewer-progress-fill"
                :style="{ animationDuration: `${slideMs}ms` }"
              />
            </div>
            <div class="viewer-hint">← → 切换 · 空格 播放/暂停 · Esc 关闭</div>
          </footer>
        </div>
      </Transition>
    </Teleport>
  </section>
</template>

<style scoped>
.otd {
  padding: 16px 18px 14px;
}
.otd-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}
.otd-title {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}
.otd-icon {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  flex: none;
  border-radius: 8px;
  background: var(--accent-soft);
  color: var(--accent);
}
.otd-icon svg {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.otd-head h2 {
  margin: 0;
  font-size: 15px;
  color: var(--text);
  letter-spacing: 0.08em;
  white-space: nowrap;
}
.otd-head .hint {
  font-size: 12px;
  color: var(--text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.otd-total {
  flex: none;
  font-size: 11px;
  color: var(--text-dim);
  letter-spacing: 0.04em;
  padding: 3px 10px;
  border-radius: 999px;
  background: var(--bg-softer);
  border: 1px solid var(--border);
}
.otd-row {
  display: flex;
  gap: 14px;
  overflow-x: auto;
  padding: 2px 2px 8px;
  scrollbar-width: thin;
}
/* 竖幅圆角小卡片，底部年份渐变标签 + 悬停浮现播放键 */
.otd-card {
  position: relative;
  flex: none;
  width: 136px;
  height: 164px;
  padding: 0;
  border: 1px solid rgba(255, 255, 255, 0.06);
  border-radius: 14px;
  overflow: hidden;
  cursor: pointer;
  background: var(--thumb-bg);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.22);
  transition: transform 0.22s cubic-bezier(0.22, 0.8, 0.3, 1), box-shadow 0.22s;
  animation: card-in 0.4s cubic-bezier(0.22, 0.8, 0.3, 1) both;
}
.otd-card:nth-child(2) {
  animation-delay: 0.05s;
}
.otd-card:nth-child(3) {
  animation-delay: 0.1s;
}
.otd-card:nth-child(4) {
  animation-delay: 0.15s;
}
.otd-card:nth-child(n + 5) {
  animation-delay: 0.2s;
}
.otd-card:hover {
  transform: translateY(-3px) scale(1.02);
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.42);
  border-color: rgba(201, 162, 39, 0.45);
}
.otd-card:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.otd-media {
  position: absolute;
  inset: 0;
  z-index: 0;
  transition: transform 0.45s cubic-bezier(0.22, 0.8, 0.3, 1);
}
.otd-media > img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
  background: var(--thumb-bg);
}
.otd-media :deep(.art-frame) {
  width: 100%;
  height: 100%;
}
.otd-card:hover .otd-media {
  transform: scale(1.06);
}
.otd-shade {
  position: absolute;
  inset: 0;
  background:
    linear-gradient(180deg, rgba(0, 0, 0, 0.18) 0%, transparent 32%),
    linear-gradient(0deg, rgba(0, 0, 0, 0.78) 0%, rgba(0, 0, 0, 0.28) 34%, transparent 62%);
  pointer-events: none;
}
.otd-label {
  position: absolute;
  inset: auto 0 0 0;
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  padding: 0 11px 10px;
  color: #fff;
  text-shadow: 0 1px 6px rgba(0, 0, 0, 0.5);
}
.otd-label b {
  font-size: 18px;
  font-weight: 700;
  letter-spacing: 0.03em;
  line-height: 1;
}
.otd-label i {
  font-style: normal;
  font-size: 11px;
  opacity: 0.88;
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.16);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
}
.otd-play {
  position: absolute;
  top: 10px;
  right: 10px;
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border-radius: 999px;
  background: rgba(10, 10, 12, 0.42);
  color: #fff;
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  border: 1px solid rgba(255, 255, 255, 0.18);
  opacity: 0;
  transform: translateY(-4px) scale(0.9);
  transition: opacity 0.2s, transform 0.2s;
  pointer-events: none;
}
.otd-play svg {
  width: 16px;
  height: 16px;
  margin-left: 1px;
}
.otd-card:hover .otd-play,
.otd-card:focus-visible .otd-play {
  opacity: 1;
  transform: translateY(0) scale(1);
}
@keyframes card-in {
  from {
    opacity: 0;
    transform: translateY(8px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

/* ---------------- 幻灯片浮层 ---------------- */
.otd-viewer {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: grid;
  place-items: center;
  padding: 72px 88px 100px;
  background: #050506;
  overflow: hidden;
  touch-action: none;
}
.viewer-bg {
  position: absolute;
  inset: -12%;
  z-index: 0;
  background-size: cover;
  background-position: center;
  filter: blur(64px) saturate(0.8) brightness(0.42);
  transform: scale(1.14);
  opacity: 0.72;
  pointer-events: none;
}
.viewer-shade {
  position: absolute;
  inset: 0;
  z-index: 1;
  pointer-events: none;
  background:
    radial-gradient(120% 90% at 50% 45%, rgba(0, 0, 0, 0.08) 0%, rgba(0, 0, 0, 0.5) 68%, rgba(0, 0, 0, 0.86) 100%),
    linear-gradient(180deg, rgba(0, 0, 0, 0.55) 0%, transparent 18%, transparent 76%, rgba(0, 0, 0, 0.68) 100%);
}
.viewer-stage {
  position: relative;
  z-index: 2;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  display: grid;
  place-items: center;
  cursor: pointer;
}
.viewer-art {
  width: 100%;
  height: 100%;
  display: grid;
  place-items: center;
  min-width: 0;
  min-height: 0;
}
.viewer-art :deep(.art-frame) {
  width: 100%;
  height: 100%;
}
.viewer-img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  user-select: none;
  filter: drop-shadow(0 24px 56px rgba(0, 0, 0, 0.6));
}
.viewer-top {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 4;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 16px 22px;
  color: rgba(255, 255, 255, 0.85);
}
.viewer-meta {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}
.viewer-year {
  font-size: 22px;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: var(--accent);
  line-height: 1;
  font-variant-numeric: tabular-nums;
}
.viewer-title {
  font-size: 14px;
  letter-spacing: 0.1em;
  color: rgba(255, 255, 255, 0.88);
}
.viewer-counter {
  margin-left: 6px;
  padding: 2px 9px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.1);
  border: 1px solid rgba(255, 255, 255, 0.1);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: rgba(255, 255, 255, 0.72);
  letter-spacing: 0.04em;
}
.viewer-spacer {
  flex: 1;
}
.viewer-btn {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 999px;
  background: transparent;
  color: rgba(255, 255, 255, 0.82);
  transition: background 0.15s, border-color 0.15s;
}
.viewer-btn:hover {
  background: rgba(255, 255, 255, 0.12);
  border-color: rgba(255, 255, 255, 0.12);
}
.viewer-btn svg {
  width: 20px;
  height: 20px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.viewer-nav {
  position: absolute;
  top: 50%;
  z-index: 4;
  transform: translateY(-50%);
  display: grid;
  place-items: center;
  width: 48px;
  height: 48px;
  padding: 0;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 999px;
  background: rgba(20, 20, 24, 0.42);
  color: rgba(255, 255, 255, 0.86);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  transition: background 0.15s, transform 0.15s, border-color 0.15s;
}
.viewer-nav:hover {
  background: rgba(255, 255, 255, 0.18);
  border-color: rgba(255, 255, 255, 0.22);
}
.viewer-nav.prev {
  left: 22px;
}
.viewer-nav.next {
  right: 22px;
}
.viewer-nav.prev:hover {
  transform: translateY(-50%) translateX(-2px);
}
.viewer-nav.next:hover {
  transform: translateY(-50%) translateX(2px);
}
.viewer-nav svg {
  width: 24px;
  height: 24px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.viewer-foot {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 4;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 9px;
  padding: 0 28px 18px;
  pointer-events: none;
}
.viewer-caption {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
  justify-content: center;
  padding: 5px 16px;
  border-radius: 999px;
  background: rgba(14, 14, 16, 0.52);
  backdrop-filter: blur(18px) saturate(1.3);
  -webkit-backdrop-filter: blur(18px) saturate(1.3);
  border: 1px solid rgba(255, 255, 255, 0.1);
  max-width: calc(100vw - 32px);
}
.viewer-cap-title {
  font-size: 13px;
  letter-spacing: 0.08em;
  color: var(--accent);
  white-space: nowrap;
}
.viewer-cap-sub {
  font-size: 11px;
  letter-spacing: 0.04em;
  color: rgba(255, 255, 255, 0.58);
  white-space: nowrap;
}
.viewer-progress {
  position: relative;
  width: min(320px, 60vw);
  height: 3px;
  border-radius: 999px;
  overflow: hidden;
  background: rgba(255, 255, 255, 0.16);
}
.viewer-progress-fill {
  position: absolute;
  inset: 0;
  transform-origin: left center;
  background: var(--accent);
  animation-name: slide-progress;
  animation-timing-function: linear;
  animation-fill-mode: forwards;
}
@keyframes slide-progress {
  from {
    transform: scaleX(0);
  }
  to {
    transform: scaleX(1);
  }
}
.viewer-hint {
  font-size: 11px;
  letter-spacing: 0.08em;
  color: rgba(255, 255, 255, 0.42);
}

/* 浮层转场 */
.viewer-enter-active,
.viewer-leave-active {
  transition: opacity 0.26s ease;
}
.viewer-enter-from,
.viewer-leave-to {
  opacity: 0;
}
.viewer-bg-enter-active,
.viewer-bg-leave-active {
  transition: opacity 0.7s ease;
}
.viewer-bg-enter-from,
.viewer-bg-leave-to {
  opacity: 0;
}
.slidefade-enter-active,
.slidefade-leave-active {
  transition: opacity 0.32s ease, transform 0.36s ease;
}
.slidefade-enter-from {
  opacity: 0;
  transform: scale(1.015);
}
.slidefade-leave-to {
  opacity: 0;
  transform: scale(0.992);
}

@media (max-width: 640px) {
  .otd {
    padding: 14px 14px 12px;
  }
  .otd-head .hint,
  .otd-total {
    display: none;
  }
  .otd-card {
    width: 118px;
    height: 142px;
  }
  .otd-viewer {
    padding: 60px 12px 90px;
  }
  .viewer-top {
    padding: 12px 14px;
  }
  .viewer-year {
    font-size: 19px;
  }
  .viewer-nav {
    width: 40px;
    height: 40px;
    background: rgba(20, 20, 24, 0.36);
  }
  .viewer-nav.prev {
    left: 10px;
  }
  .viewer-nav.next {
    right: 10px;
  }
  .viewer-nav svg {
    width: 20px;
    height: 20px;
  }
  .viewer-hint {
    display: none;
  }
  .viewer-foot {
    padding-bottom: 14px;
  }
}
</style>
