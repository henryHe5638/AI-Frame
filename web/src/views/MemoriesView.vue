<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import ArtFrame from "../components/ArtFrame.vue";
import HudPanel from "../components/HudPanel.vue";
import {
  fetchMemoriesToday,
  fetchSettings,
  type HudLayout,
  type MemoriesToday,
  type Photo,
} from "../api";
import { loadHudLayout, saveHudLayout } from "../hudLayout";

const router = useRouter();

const data = ref<MemoriesToday | null>(null);
const error = ref("");
const loaded = ref(false);

const photo = computed<Photo | null>(() => data.value?.item?.photo ?? null);
const year = computed(() => data.value?.item?.year ?? "");
const memoryDateText = computed(() => {
  const [m, d] = (data.value?.date ?? "").split("-");
  if (!m || !d) return "";
  return `${Number(m)} 月 ${Number(d)} 日`;
});

/* 往年的今天没有照片时提示，并倒计时自动跳到轮播页 */
const EMPTY_REDIRECT_SEC = 30;
const redirectLeft = ref(EMPTY_REDIRECT_SEC);
let redirectTimer: number | undefined;

function clearRedirect(): void {
  window.clearInterval(redirectTimer);
  redirectTimer = undefined;
}

watch([loaded, photo, error], ([isLoaded, p, err]) => {
  if (!isLoaded || err) {
    clearRedirect();
    return;
  }
  if (p) {
    clearRedirect();
    return;
  }
  if (redirectTimer) return;
  redirectLeft.value = EMPTY_REDIRECT_SEC;
  redirectTimer = window.setInterval(() => {
    redirectLeft.value -= 1;
    if (redirectLeft.value <= 0) {
      clearRedirect();
      void router.push("/frame");
    }
  }, 1000);
});

function goFrame(): void {
  clearRedirect();
  void router.push("/frame");
}

async function load(): Promise<void> {
  error.value = "";
  try {
    data.value = await fetchMemoriesToday();
    error.value = "";
  } catch (e: unknown) {
    error.value = e instanceof Error ? e.message : "加载失败";
  } finally {
    loaded.value = true;
  }
}

/** 装裱显示方式沿用设置里的轮播配置 */
const fit = ref<"contain" | "cover" | "stretch">("contain");
const showClock = ref(false);
const showCalendar = ref(false);

const takenText = computed(() => {
  const s = photo.value?.takenAt;
  if (!s) return "";
  const t = Date.parse(s);
  if (Number.isNaN(t)) return s;
  return new Date(t).toLocaleDateString("zh-CN", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
});

/* ---------------- 时钟 / 日历 ---------------- */

const now = ref(new Date());
let clockTimer: number | undefined;

const timeText = computed(() =>
  now.value.toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit" })
);
const secondText = computed(() => String(now.value.getSeconds()).padStart(2, "0"));
const clockDateText = computed(() =>
  now.value.toLocaleDateString("zh-CN", {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "long",
  })
);

const weekdays = ["一", "二", "三", "四", "五", "六", "日"];
const monthTitle = computed(
  () => `${now.value.getFullYear()} 年 ${now.value.getMonth() + 1} 月`
);
const today = computed(() => now.value.getDate());
const calendarCells = computed<Array<number | null>>(() => {
  const y = now.value.getFullYear();
  const m = now.value.getMonth();
  const firstWeekday = (new Date(y, m, 1).getDay() + 6) % 7;
  const days = new Date(y, m + 1, 0).getDate();
  const cells: Array<number | null> = Array.from({ length: firstWeekday }, () => null);
  for (let d = 1; d <= days; d++) cells.push(d);
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
});

/* ---------------- 布局编辑（与轮播页共用时钟/日历布局） ---------------- */

const editing = ref(false);
const clockLayout = ref<HudLayout | null>(null);
const calendarLayout = ref<HudLayout | null>(null);
const captionLayout = ref<HudLayout | null>(null);
const saveState = ref<"idle" | "saving" | "saved" | "error">("idle");

let saveTimer: number | undefined;
let savedTimer: number | undefined;

function commitLayouts(): void {
  window.clearTimeout(saveTimer);
  saveState.value = "saving";
  saveTimer = window.setTimeout(() => {
    saveHudLayout("clock", clockLayout.value);
    saveHudLayout("calendar", calendarLayout.value);
    saveHudLayout("caption", captionLayout.value);
    saveState.value = "saved";
    window.clearTimeout(savedTimer);
    savedTimer = window.setTimeout(() => {
      if (saveState.value === "saved") saveState.value = "idle";
    }, 2200);
  }, 450);
}

function normalizeLayout(l: HudLayout | null | undefined): HudLayout | null {
  if (!l) return null;
  return {
    x: Math.min(0.97, Math.max(0.03, l.x)),
    y: Math.min(0.97, Math.max(0.03, l.y)),
    scale: Math.min(3, Math.max(0.4, l.scale)),
  };
}

function resetLayout(which: "clock" | "calendar" | "caption"): void {
  if (which === "clock") clockLayout.value = null;
  else if (which === "calendar") calendarLayout.value = null;
  else captionLayout.value = null;
  commitLayouts();
}

const captionStyle = computed(() => {
  const l = captionLayout.value;
  if (!l) return undefined;
  return {
    left: `${l.x * 100}%`,
    top: `${l.y * 100}%`,
    bottom: "auto",
    transform: "translate(-50%, -50%)",
  };
});

let dragOffset = { dx: 0, dy: 0 };

function startCaptionDrag(e: PointerEvent): void {
  if (!editing.value) return;
  e.preventDefault();
  const handle = e.currentTarget as HTMLElement;
  handle.setPointerCapture(e.pointerId);
  const box = handle.closest(".caption") as HTMLElement | null;
  if (!box) return;
  const rect = box.getBoundingClientRect();
  dragOffset = {
    dx: e.clientX - (rect.left + rect.width / 2),
    dy: e.clientY - (rect.top + rect.height / 2),
  };
  const move = (ev: PointerEvent): void => {
    const x = Math.min(0.97, Math.max(0.03, (ev.clientX - dragOffset.dx) / window.innerWidth));
    const y = Math.min(0.97, Math.max(0.03, (ev.clientY - dragOffset.dy) / window.innerHeight));
    captionLayout.value = { x, y, scale: captionLayout.value?.scale ?? 1 };
  };
  const up = (): void => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    commitLayouts();
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}

/* ---------------- 标签自动隐藏 ---------------- */

const visible = ref(true);
let hideTimer: number | undefined;

function show(): void {
  visible.value = true;
  window.clearTimeout(hideTimer);
  if (editing.value) return;
  hideTimer = window.setTimeout(() => (visible.value = false), 3000);
}

function toggleEditing(): void {
  editing.value = !editing.value;
  if (editing.value) {
    visible.value = true;
    window.clearTimeout(hideTimer);
  } else {
    show();
  }
}

function onKey(e: KeyboardEvent): void {
  if (e.key === "Escape" && editing.value) {
    editing.value = false;
    show();
  }
}

let midnightTimer: number | undefined;

/** 跨过零点时自动重取，让页面内容跟着换到新的一天 */
function scheduleMidnightReload(): void {
  const next = new Date();
  next.setHours(24, 0, 5, 0);
  midnightTimer = window.setTimeout(() => {
    void load();
    scheduleMidnightReload();
  }, next.getTime() - Date.now());
}

onMounted(() => {
  void load();
  fetchSettings()
    .then((s) => {
      fit.value = s.frameFit;
      showClock.value = s.frameShowClock;
      showCalendar.value = s.frameShowCalendar;
      // 时钟 / 日历布局与轮播页共用本设备记录
      clockLayout.value = loadHudLayout("clock", normalizeLayout(s.frameClockLayout));
      calendarLayout.value = loadHudLayout("calendar", normalizeLayout(s.frameCalendarLayout));
      captionLayout.value = loadHudLayout("caption");
    })
    .catch(() => {
      clockLayout.value = loadHudLayout("clock");
      calendarLayout.value = loadHudLayout("calendar");
      captionLayout.value = loadHudLayout("caption");
    });
  scheduleMidnightReload();
  clockTimer = window.setInterval(() => (now.value = new Date()), 1000);
  window.addEventListener("keydown", onKey);
  show();
});

onBeforeUnmount(() => {
  clearRedirect();
  window.clearTimeout(midnightTimer);
  window.clearInterval(clockTimer);
  window.clearTimeout(hideTimer);
  window.clearTimeout(saveTimer);
  window.clearTimeout(savedTimer);
  window.removeEventListener("keydown", onKey);
});
</script>

<template>
  <div class="memories-view" @mousemove="show" @pointerdown="show">
    <Transition name="ambient">
      <div
        v-if="photo"
        :key="photo.id"
        class="ambient"
        :style="{ backgroundImage: `url(${photo.imageUrl})` }"
      />
    </Transition>
    <div class="vignette" />

    <Transition name="slidefade">
      <div v-if="photo" :key="photo.id" class="slide" :class="`fit-${fit}`">
        <ArtFrame v-if="photo.instruction" :photo="photo" size="preview" eager :fit="fit" />
        <img v-else class="plain" :src="photo.imageUrl" :alt="photo.fileName ?? ''" />
      </div>
    </Transition>

    <div v-if="error" class="state error">
      <span>{{ error }}</span>
      <button class="retry" @click="load">重新加载</button>
    </div>
    <div v-else-if="!loaded" class="state loading">
      <span class="spinner" aria-hidden="true" />
      <span>正在翻找往年的今天…</span>
    </div>
    <div v-else-if="!photo" class="state empty">
      <span class="empty-title">往年的今天，空空如也</span>
      <span class="empty-sub">回忆还在路上，今天先放个假～</span>
      <span class="empty-redirect">{{ redirectLeft }} 秒后自动开溜去轮播</span>
      <button class="retry" @click="goFrame">不等了，先溜</button>
    </div>

    <HudPanel
      v-if="showClock"
      placement="clock"
      :layout="clockLayout"
      :editing="editing"
      @update:layout="clockLayout = $event"
      @commit="commitLayouts"
      @reset="resetLayout('clock')"
    >
      <div class="clock">
        <div class="time">
          <b>{{ timeText }}</b><span>{{ secondText }}</span>
        </div>
        <div class="date">{{ clockDateText }}</div>
      </div>
    </HudPanel>

    <HudPanel
      v-if="showCalendar"
      placement="calendar"
      :layout="calendarLayout"
      :editing="editing"
      @update:layout="calendarLayout = $event"
      @commit="commitLayouts"
      @reset="resetLayout('calendar')"
    >
      <div class="calendar">
        <div class="cal-title">{{ monthTitle }}</div>
        <div class="cal-grid">
          <span v-for="(w, i) in weekdays" :key="`w${i}`" class="wd">{{ w }}</span>
          <span
            v-for="(d, i) in calendarCells"
            :key="`d${i}`"
            class="day"
            :class="{ empty: d === null, today: d === today }"
          >
            {{ d ?? "" }}
          </span>
        </div>
      </div>
    </HudPanel>

    <div v-if="editing && photo" class="layout-hint">
      <span>拖动标签 / 时钟 / 日历调整位置，拖动右下角圆点或滚轮缩放</span>
      <span v-if="saveState === 'saving'" class="hint-save">保存中…</span>
      <span v-else-if="saveState === 'saved'" class="hint-save ok">已保存</span>
      <span v-else-if="saveState === 'error'" class="hint-save err">保存失败</span>
    </div>

    <Transition name="fade">
      <div
        v-if="photo && !error && visible"
        class="caption"
        :class="{ editing }"
        :style="captionStyle"
      >
        <span
          v-if="editing"
          class="cap-grip"
          title="拖动标签，双击恢复默认位置"
          @pointerdown="startCaptionDrag"
          @dblclick="resetLayout('caption')"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="9" cy="7" r="1.3" />
            <circle cx="15" cy="7" r="1.3" />
            <circle cx="9" cy="12" r="1.3" />
            <circle cx="15" cy="12" r="1.3" />
            <circle cx="9" cy="17" r="1.3" />
            <circle cx="15" cy="17" r="1.3" />
          </svg>
        </span>
        <span class="cap-year">{{ year }}</span>
        <span class="cap-divider" aria-hidden="true" />
        <span class="cap-info">
          <span class="title">那年今日<template v-if="memoryDateText"> · {{ memoryDateText }}</template></span>
          <span class="sub">
            {{ takenText }}
            <template v-if="photo.totalScore != null"> · 总分 {{ photo.totalScore }}</template>
          </span>
        </span>
        <button
          class="cap-edit"
          :class="{ active: editing }"
          :aria-label="editing ? '完成布局' : '调整标签位置'"
          @click.stop="toggleEditing"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 3v18M3 12h18" />
            <path d="M9 6.5 12 3.5l3 3M9 17.5l3 3 3-3M6.5 9l-3 3 3 3M17.5 9l3 3-3 3" />
          </svg>
        </button>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.memories-view {
  position: fixed;
  inset: 0;
  background: #060607;
  overflow: hidden;
}
.ambient {
  position: absolute;
  inset: -10%;
  z-index: 0;
  background-size: cover;
  background-position: center;
  filter: blur(56px) saturate(0.75) brightness(0.55);
  transform: scale(1.12);
  opacity: 0.62;
  animation: ambient-drift 26s ease-in-out infinite alternate;
}
@keyframes ambient-drift {
  from {
    transform: scale(1.12) translate3d(0, 0, 0);
  }
  to {
    transform: scale(1.18) translate3d(1.4%, -1%, 0);
  }
}
.vignette {
  position: absolute;
  inset: 0;
  z-index: 1;
  background:
    radial-gradient(120% 92% at 50% 40%, rgba(0, 0, 0, 0.08) 0%, rgba(0, 0, 0, 0.52) 62%, rgba(0, 0, 0, 0.88) 100%),
    linear-gradient(0deg, rgba(0, 0, 0, 0.48), transparent 32%),
    linear-gradient(180deg, rgba(0, 0, 0, 0.42), transparent 22%);
}
.slide {
  position: absolute;
  inset: 0;
  z-index: 2;
  padding: clamp(14px, 4.5vmin, 64px);
  display: grid;
  place-items: center;
}
/* 与轮播页一致：contain 由照片光晕铺满全屏，cover / stretch 本来满屏，不留黑边 */
.slide.fit-cover,
.slide.fit-stretch,
.slide.fit-contain {
  padding: 0;
}
.slide :deep(.art-frame) {
  width: 100%;
  height: 100%;
}
.plain {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  border-radius: 6px;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.5);
}
.slide.fit-cover .plain {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.slide.fit-stretch .plain {
  width: 100%;
  height: 100%;
  object-fit: fill;
}
.state {
  position: absolute;
  inset: 0;
  z-index: 5;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  color: rgba(255, 255, 255, 0.55);
  padding: 40px;
  text-align: center;
  letter-spacing: 0.04em;
}
.state.loading {
  font-size: 13px;
}
.spinner {
  width: 26px;
  height: 26px;
  border-radius: 999px;
  border: 2px solid rgba(255, 255, 255, 0.16);
  border-top-color: var(--accent);
  animation: spin 0.9s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.state.empty .empty-title {
  font-size: 16px;
  letter-spacing: 0.1em;
  color: rgba(255, 255, 255, 0.78);
}
.state.empty .empty-sub {
  font-size: 13px;
  color: rgba(255, 255, 255, 0.42);
}
.state.empty .empty-redirect {
  margin-top: 6px;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.5);
  font-variant-numeric: tabular-nums;
}
.state.error {
  color: rgba(255, 255, 255, 0.7);
}
.retry {
  padding: 7px 18px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.18);
  background: rgba(255, 255, 255, 0.08);
  color: rgba(255, 255, 255, 0.86);
}
.retry:hover {
  background: rgba(255, 255, 255, 0.16);
  border-color: rgba(255, 255, 255, 0.28);
}

/* 时钟与日历内容（浮层容器样式在 HudPanel 组件内） */
.clock {
  min-width: clamp(150px, 17vmin, 380px);
  text-align: right;
}
.clock .time {
  display: flex;
  align-items: baseline;
  justify-content: flex-end;
  gap: clamp(4px, 0.6vmin, 12px);
  font-variant-numeric: tabular-nums;
}
.clock .time b {
  font-size: clamp(26px, 5vmin, 116px);
  font-weight: 200;
  line-height: 1;
  letter-spacing: 0.02em;
}
.clock .time span {
  font-size: clamp(11px, 1.7vmin, 40px);
  color: var(--accent);
  font-variant-numeric: tabular-nums;
}
.clock .date {
  margin-top: clamp(3px, 0.5vmin, 12px);
  font-size: clamp(10px, 1.35vmin, 30px);
  color: rgba(255, 255, 255, 0.6);
  letter-spacing: 0.08em;
}
.calendar {
  width: clamp(180px, 20vmin, 470px);
}
.cal-title {
  font-size: clamp(11px, 1.3vmin, 30px);
  letter-spacing: 0.14em;
  color: var(--accent);
  margin-bottom: clamp(6px, 0.9vmin, 20px);
  text-align: center;
}
.cal-grid {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  gap: clamp(2px, 0.3vmin, 6px) 0;
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.cal-grid .wd {
  font-size: clamp(9px, 1.05vmin, 24px);
  color: rgba(255, 255, 255, 0.42);
  padding-bottom: clamp(2px, 0.4vmin, 8px);
}
.cal-grid .day {
  font-size: clamp(10px, 1.2vmin, 28px);
  line-height: clamp(20px, 2.4vmin, 56px);
  color: rgba(255, 255, 255, 0.78);
  border-radius: 50%;
}
.cal-grid .day.empty {
  visibility: hidden;
}
.cal-grid .day.today {
  background: var(--accent);
  color: #17120a;
  font-weight: 700;
}
.layout-hint {
  position: absolute;
  z-index: 21;
  left: 50%;
  top: clamp(16px, 3.5vh, 34px);
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  flex-wrap: wrap;
  max-width: calc(100vw - 32px);
  padding: 8px 18px;
  border-radius: 999px;
  background: rgba(14, 14, 16, 0.74);
  backdrop-filter: blur(16px) saturate(1.2);
  -webkit-backdrop-filter: blur(16px) saturate(1.2);
  border: 1px solid rgba(255, 255, 255, 0.14);
  color: rgba(255, 255, 255, 0.82);
  font-size: clamp(11px, 1.3vmin, 15px);
  letter-spacing: 0.03em;
  text-align: center;
  pointer-events: none;
}
.hint-save {
  color: rgba(255, 255, 255, 0.55);
}
.hint-save.ok {
  color: var(--ok);
}
.hint-save.err {
  color: var(--danger);
}

.caption {
  position: absolute;
  z-index: 6;
  left: 50%;
  bottom: clamp(20px, 5vh, 48px);
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: clamp(12px, 1.8vmin, 20px);
  padding: clamp(9px, 1.2vmin, 14px) clamp(20px, 2.4vmin, 28px);
  border-radius: 22px;
  background: rgba(14, 14, 16, 0.58);
  backdrop-filter: blur(22px) saturate(1.35);
  -webkit-backdrop-filter: blur(22px) saturate(1.35);
  border: 1px solid rgba(255, 255, 255, 0.13);
  box-shadow: 0 12px 36px rgba(0, 0, 0, 0.5);
  pointer-events: none;
  white-space: nowrap;
  max-width: calc(100vw - 32px);
}
.caption.editing {
  pointer-events: auto;
  outline: 1px dashed rgba(240, 216, 120, 0.55);
  outline-offset: 4px;
}
.cap-grip {
  display: grid;
  place-items: center;
  width: 22px;
  height: 34px;
  margin: 0 -6px;
  color: rgba(240, 216, 120, 0.75);
  cursor: grab;
  touch-action: none;
}
.cap-grip:active {
  cursor: grabbing;
}
.cap-grip svg {
  width: 16px;
  height: 16px;
  fill: currentColor;
  stroke: none;
}
.cap-year {
  font-size: clamp(24px, 3.6vmin, 40px);
  font-weight: 700;
  line-height: 1;
  letter-spacing: 0.02em;
  color: var(--accent);
  font-variant-numeric: tabular-nums;
  text-shadow: 0 2px 16px rgba(201, 162, 39, 0.35);
}
.cap-divider {
  width: 1px;
  align-self: stretch;
  background: linear-gradient(transparent, rgba(255, 255, 255, 0.22), transparent);
}
.cap-info {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}
.caption .title {
  font-size: clamp(13px, 1.7vmin, 18px);
  letter-spacing: 0.1em;
  color: rgba(255, 255, 255, 0.9);
}
.caption .sub {
  font-size: clamp(11px, 1.3vmin, 13px);
  color: rgba(255, 255, 255, 0.56);
  letter-spacing: 0.04em;
  overflow: hidden;
  text-overflow: ellipsis;
}
.cap-edit {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  padding: 0;
  margin-left: -2px;
  border: 1px solid transparent;
  border-radius: 999px;
  background: transparent;
  color: rgba(255, 255, 255, 0.5);
  pointer-events: auto;
  transition: background 0.15s, color 0.15s, border-color 0.15s;
}
.cap-edit:hover {
  background: rgba(255, 255, 255, 0.12);
  color: rgba(255, 255, 255, 0.9);
  border-color: rgba(255, 255, 255, 0.14);
}
.cap-edit.active {
  background: rgba(201, 162, 39, 0.22);
  border-color: rgba(240, 216, 120, 0.5);
  color: #f0d878;
}
.cap-edit svg {
  width: 17px;
  height: 17px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.3s ease;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
.ambient-enter-active,
.ambient-leave-active {
  transition: opacity 1.2s ease;
}
.ambient-enter-from,
.ambient-leave-to {
  opacity: 0;
}
.slidefade-enter-active,
.slidefade-leave-active {
  transition: opacity 0.8s ease, transform 0.9s ease;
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
  .caption {
    gap: 12px;
    padding: 9px 14px;
    border-radius: 18px;
  }
  .cap-year {
    font-size: 26px;
  }
}
</style>
