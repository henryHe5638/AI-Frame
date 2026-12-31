<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import ArtFrame from "../components/ArtFrame.vue";
import MemoriesOnThisDay from "../components/MemoriesOnThisDay.vue";
import {
  cartoonizePhoto,
  fetchPhoto,
  fetchPhotoIndex,
  fetchPhotoInfo,
  fetchSettings,
  fetchPhotos,
  fetchQueue,
  fetchStats,
  markPhotos,
  regeneratePhoto,
  reauditPhoto,
  recomposePhoto,
  assetImageUrl,
  syncImmich,
  votePhoto,
  type Photo,
  type PhotoIndexItem,
  type PhotoInfo,
  type PhotoSort,
  type QueueStatus,
  type Settings,
  type Stats,
  type Vote,
} from "../api";
import { downloadComposed } from "../renderExport";
import { wgs84ToGcj02 } from "../gcj02";
import { initAMapApiLoader, ElAmap, ElAmapMarker } from "@vuemap/vue-amap";

/* ---------------- 拍摄地点地图（与轮播页一致） ----------------
 * 设置里填了高德 key 用 vue-amap 可交互地图；否则退回免 key 的高德静态瓦片。
 * EXIF 坐标是 WGS-84，高德底图是 GCJ-02，统一转换避免国内偏移。
 */

const settings = ref<Settings | null>(null);
const amapEnabled = computed(() => !!settings.value?.amapKey);
const amapReady = ref(false);
let amapInitStarted = false;

/** 首次打开信息面板时才加载高德 SDK（loader 只会真正注入一次脚本） */
function ensureAmapLoaded(): void {
  if (!amapEnabled.value || amapInitStarted) return;
  amapInitStarted = true;
  try {
    (window as unknown as { _AMapSecurityConfig?: { securityJsCode: string } })._AMapSecurityConfig = {
      securityJsCode: settings.value?.amapSecurityCode ?? "",
    };
    Promise.resolve(initAMapApiLoader({ key: settings.value!.amapKey! }) as unknown)
      .then(() => (amapReady.value = true))
      .catch(() => {});
  } catch {
    /* SDK 注入失败：静态瓦片兜底 */
  }
}

/** 详情按页回拉（与索引同序），页大小 */
const PAGE = 100;

/* ---------------- 筛选条件持久化（localStorage） ---------------- */

const FILTER_KEY = "photosView.filters";
const LAYOUT_KEY = "photosView.layout";

/** 合并后的单一筛选值：状态 / 漫画化 / 赞踩互斥，只能选一个 */
type PhotoFilter =
  | "all"
  | "passed"
  | "rejected"
  | "duplicate"
  | "pending"
  | "cartoonDone"
  | "cartoonRunning"
  | "cartoonFailed"
  | "cartoonNone"
  | "liked"
  | "disliked";

const PHOTO_FILTERS: readonly PhotoFilter[] = [
  "all",
  "passed",
  "rejected",
  "duplicate",
  "pending",
  "cartoonDone",
  "cartoonRunning",
  "cartoonFailed",
  "cartoonNone",
  "liked",
  "disliked",
];

/** 合并筛选 → 后端 status / cartoon / vote 参数（三组互斥，每次只带一组） */
const FILTER_PARAMS: Record<PhotoFilter, { status: string; cartoon: string; vote: string }> = {
  all: { status: "all", cartoon: "all", vote: "all" },
  passed: { status: "passed", cartoon: "all", vote: "all" },
  rejected: { status: "rejected", cartoon: "all", vote: "all" },
  duplicate: { status: "duplicate", cartoon: "all", vote: "all" },
  pending: { status: "pending", cartoon: "all", vote: "all" },
  cartoonDone: { status: "all", cartoon: "done", vote: "all" },
  cartoonRunning: { status: "all", cartoon: "running", vote: "all" },
  cartoonFailed: { status: "all", cartoon: "failed", vote: "all" },
  cartoonNone: { status: "all", cartoon: "none", vote: "all" },
  liked: { status: "all", cartoon: "all", vote: "liked" },
  disliked: { status: "all", cartoon: "all", vote: "disliked" },
};

interface SavedFilters {
  filter?: string;
  startDate?: string;
  endDate?: string;
  sortBy?: string;
  sortOrder?: string;
}

function loadFilters(): SavedFilters {
  try {
    return JSON.parse(localStorage.getItem(FILTER_KEY) ?? "{}") as SavedFilters;
  } catch {
    return {};
  }
}

function savedPhotoFilter(s: SavedFilters): PhotoFilter {
  return PHOTO_FILTERS.includes(s.filter as PhotoFilter) ? (s.filter as PhotoFilter) : "all";
}

const savedFilters = loadFilters();
const SORT_VALUES = ["taken", "audited", "composed", "cartooned"];

const photoFilter = ref<PhotoFilter>(savedPhotoFilter(savedFilters));
const startDate = ref(typeof savedFilters.startDate === "string" ? savedFilters.startDate : "");
const endDate = ref(typeof savedFilters.endDate === "string" ? savedFilters.endDate : "");
const sortBy = ref<PhotoSort>(
  SORT_VALUES.includes(savedFilters.sortBy ?? "") ? (savedFilters.sortBy as PhotoSort) : "taken"
);
const sortOrder = ref<"asc" | "desc">(savedFilters.sortOrder === "asc" ? "asc" : "desc");

watch([photoFilter, startDate, endDate, sortBy, sortOrder], () => {
  localStorage.setItem(
    FILTER_KEY,
    JSON.stringify({
      filter: photoFilter.value,
      startDate: startDate.value,
      endDate: endDate.value,
      sortBy: sortBy.value,
      sortOrder: sortOrder.value,
    })
  );
});

/* ---------------- 布局偏好（模式 + 缩放） ---------------- */

type LayoutMode = "uniform" | "justified";

interface SavedLayout {
  mode?: string;
  zoom?: number;
}

function loadLayout(): SavedLayout {
  try {
    return JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "{}") as SavedLayout;
  } catch {
    return {};
  }
}

const savedLayout = loadLayout();
const layoutMode = ref<LayoutMode>(savedLayout.mode === "uniform" ? "uniform" : "justified");
/** 网格缩放：0.5（小图密排）~ 2.2（大图） */
const zoom = ref(
  typeof savedLayout.zoom === "number" && savedLayout.zoom >= 0.5 && savedLayout.zoom <= 2.2
    ? savedLayout.zoom
    : 1
);

watch([layoutMode, zoom], () => {
  localStorage.setItem(LAYOUT_KEY, JSON.stringify({ mode: layoutMode.value, zoom: zoom.value }));
});

/* ---------------- 全量轻量索引 + 按窗口加载详情 ---------------- */

const index = ref<PhotoIndexItem[]>([]);
/** 详情缓存：索引位置 → Photo，随窗口滚动加载 / 卸载 */
const detailMap = reactive(new Map<number, Photo>());
const loadedPages = new Set<number>();
/** 进行中请求的取消器：页码 → AbortController，页面滑出保留窗口时中止排队中的请求 */
const pendingPages = new Map<number, AbortController>();
const loadingIndex = ref(false);
const error = ref("");
const loaded = ref(false);

const stats = ref<Stats | null>(null);
const queue = ref<QueueStatus | null>(null);
const syncing = ref(false);
/** 移动端筛选面板展开状态 */
const filtersOpen = ref(false);

const detail = ref<Photo | null>(null);
const detailLoading = ref(false);
const detailMsg = ref("");

let pollTimer: number | undefined;

/** 当前筛选条件对应的列表参数（索引与详情分页必须完全一致，保证顺序对齐） */
function listParams() {
  const filter = FILTER_PARAMS[photoFilter.value];
  return {
    status: filter.status as never,
    cartoon: filter.cartoon as never,
    vote: filter.vote as never,
    startDate: startDate.value ? new Date(startDate.value).toISOString() : undefined,
    endDate: endDate.value
      ? new Date(new Date(endDate.value).getTime() + 24 * 3600 * 1000 - 1).toISOString()
      : undefined,
    sort: sortBy.value,
    order: sortOrder.value,
  };
}

async function loadIndex(): Promise<void> {
  loadingIndex.value = true;
  error.value = "";
  clearSelection();
  try {
    const res = await fetchPhotoIndex(listParams());
    index.value = res.items;
    detailMap.clear();
    mountedRawThumbs.clear();
    loadedPages.clear();
    abortPendingPages();
    window.scrollTo({ top: 0 });
    updateScrollState();
  } catch (e) {
    error.value = e instanceof Error ? e.message : "加载失败";
  } finally {
    loadingIndex.value = false;
    loaded.value = true;
  }
}

/** 中止所有在途分页请求（索引重载 / 列表结构变化前调用） */
function abortPendingPages(): void {
  for (const ac of pendingPages.values()) ac.abort();
  pendingPages.clear();
}

/** 按需加载 [lo, hi] 索引范围内的详情页，并卸载远离窗口的页 */
function ensureRange(lo: number, hi: number): void {
  const len = index.value.length;
  if (len === 0) return;
  lo = Math.max(0, lo);
  hi = Math.min(len - 1, hi);
  if (hi < lo) return;
  const p0 = Math.floor(lo / PAGE);
  const p1 = Math.floor(hi / PAGE);
  for (let p = p0; p <= p1; p++) {
    if (loadedPages.has(p) || pendingPages.has(p)) continue;
    const ac = new AbortController();
    pendingPages.set(p, ac);
    fetchPhotos({ ...listParams(), page: p + 1, pageSize: PAGE, signal: ac.signal })
      .then((res) => {
        loadedPages.add(p);
        res.items.forEach((photo, j) => {
          const idx = p * PAGE + j;
          // 索引与分页同序；id 对不上说明期间数据变了，丢弃等索引重载
          if (idx < index.value.length && index.value[idx]!.id === photo.id) {
            detailMap.set(idx, photo);
          }
        });
      })
      .catch(() => {
        /* 失败/被中止都不记 loaded，下次滚动自动重试 */
      })
      .finally(() => pendingPages.delete(p));
  }
  // 卸载：窗口上下各保留 3 页，之外的全部释放（滚动回去会重新拉取）；
  // 还在排队 / 传输中的请求一并中止，避免快速拖动时旧请求堵在连接池里拖慢新位置
  for (const p of [...loadedPages]) {
    if (p < p0 - 3 || p > p1 + 3) {
      loadedPages.delete(p);
      for (let i = p * PAGE; i < (p + 1) * PAGE; i++) detailMap.delete(i);
    }
  }
  for (const [p, ac] of [...pendingPages]) {
    if (p < p0 - 3 || p > p1 + 3) {
      ac.abort();
      pendingPages.delete(p);
    }
  }
}

async function loadStats(): Promise<void> {
  try {
    stats.value = await fetchStats();
  } catch {
    stats.value = null;
  }
}

async function loadQueue(): Promise<void> {
  try {
    queue.value = await fetchQueue();
  } catch {
    queue.value = null;
  }
}

function search(): void {
  void loadIndex();
}

function onSync(): void {
  syncing.value = true;
  syncImmich()
    .then((r) => {
      if (r && typeof r === "object" && "error" in r && r.error) alert(`同步失败：${r.error}`);
      void loadIndex();
      void loadStats();
    })
    .catch((e: unknown) => alert(e instanceof Error ? e.message : "同步失败"))
    .finally(() => (syncing.value = false));
}

/* ---------------- 日期分组与虚拟布局 ---------------- */

interface CellBox {
  i: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface HeaderBox {
  label: string;
  y: number;
}

interface MonthBucket {
  key: string;
  label: string;
  firstIdx: number;
  count: number;
  /** 该月第一张照片在墙里的 y（布局后填入） */
  y: number;
}

interface WallLayout {
  boxes: CellBox[];
  headers: HeaderBox[];
  totalH: number;
  months: MonthBucket[];
}

const GAP = 6;
const HEADER_H = 38;

const wallEl = ref<HTMLElement | null>(null);
const wallWidth = ref(0);
/** 墙顶相对文档的偏移（滚动时刷新） */
const wallTop = ref(0);
const scrollY = ref(0);
const viewportH = ref(window.innerHeight);

const WEEK = ["日", "一", "二", "三", "四", "五", "六"];

function dayLabel(d: Date): string {
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 周${WEEK[d.getDay()]}`;
}

function monthLabel(d: Date): string {
  return `${d.getFullYear()}年${d.getMonth() + 1}月`;
}

/** 整面墙的一次性布局：纯函数，索引 / 宽度 / 模式 / 缩放变化时重算 */
const wallLayout = computed<WallLayout>(() => {
  const items = index.value;
  const W = wallWidth.value;
  const empty: WallLayout = { boxes: [], headers: [], totalH: 0, months: [] };
  if (items.length === 0 || W <= 0) return empty;

  // 按拍摄日期分组（仅拍摄时间排序时分组；其它排序一整组无表头）
  const groupByDay = sortBy.value === "taken";
  interface Group {
    label: string | null;
    monthKey: string | null;
    monthLbl: string | null;
    start: number;
    end: number;
  }
  const groups: Group[] = [];
  let cur: Group | null = null;
  for (let i = 0; i < items.length; i++) {
    const t = items[i]!.t;
    const d = t ? new Date(t) : null;
    const valid = d && !Number.isNaN(d.getTime());
    const label = groupByDay ? (valid ? dayLabel(d) : "未知日期") : null;
    const mKey = valid ? `${d.getFullYear()}-${d.getMonth()}` : "未知";
    const mLbl = valid ? monthLabel(d) : "未知日期";
    if (!cur || cur.label !== label) {
      cur = { label, monthKey: mKey, monthLbl: mLbl, start: i, end: i };
      groups.push(cur);
    }
    cur.end = i;
  }

  const boxes: CellBox[] = [];
  const headers: HeaderBox[] = [];
  const months: MonthBucket[] = [];
  let y = 0;
  let curMonth: MonthBucket | null = null;

  const pushMonth = (g: Group, atY: number): void => {
    if (!groupByDay || !g.monthKey) return;
    if (!curMonth || curMonth.key !== g.monthKey) {
      curMonth = { key: g.monthKey, label: g.monthLbl ?? "", firstIdx: g.start, count: 0, y: atY };
      months.push(curMonth);
    }
    curMonth.count += g.end - g.start + 1;
  };

  if (layoutMode.value === "uniform") {
    // 统一大小：单元格固定 4:3，列宽随缩放变化
    const minCol = 200 * zoom.value;
    const cols = Math.max(1, Math.floor((W + GAP) / (minCol + GAP)));
    const cw = (W - (cols - 1) * GAP) / cols;
    const ch = (cw * 3) / 4;
    for (const g of groups) {
      pushMonth(g, y);
      if (g.label) {
        headers.push({ label: g.label, y });
        y += HEADER_H;
      }
      const n = g.end - g.start + 1;
      for (let k = 0; k < n; k++) {
        const row = Math.floor(k / cols);
        const col = k % cols;
        boxes.push({ i: g.start + k, x: col * (cw + GAP), y: y + row * (ch + GAP), w: cw, h: ch });
      }
      y += Math.ceil(n / cols) * (ch + GAP);
    }
  } else {
    // 按图片宽高比逐行排布（类 immich）：目标行高随缩放变化
    const targetH = Math.min(480, Math.max(90, 190 * zoom.value));
    for (const g of groups) {
      pushMonth(g, y);
      if (g.label) {
        headers.push({ label: g.label, y });
        y += HEADER_H;
      }
      let rowStart = g.start;
      let sumAr = 0;
      let rowY = y;
      const flush = (rowEnd: number, stretch: boolean): void => {
        const n = rowEnd - rowStart + 1;
        if (n <= 0) return;
        let h = stretch ? (W - (n - 1) * GAP) / sumAr : targetH;
        // 防止个别超宽图把一行拉得过高
        h = Math.min(h, targetH * 1.6);
        let x = 0;
        for (let i = rowStart; i <= rowEnd; i++) {
          const it = items[i]!;
          const ar = it.w && it.h && it.w > 0 && it.h > 0 ? it.w / it.h : 4 / 3;
          const w = h * ar;
          boxes.push({ i, x, y: rowY, w: Math.max(20, w), h });
          x += w + GAP;
        }
        rowY += h + GAP;
      };
      for (let i = g.start; i <= g.end; i++) {
        const it = items[i]!;
        const ar = it.w && it.h && it.w > 0 && it.h > 0 ? it.w / it.h : 4 / 3;
        if (sumAr > 0 && (sumAr + ar) * targetH > W + GAP) {
          flush(i - 1, true);
          rowStart = i;
          sumAr = 0;
        }
        sumAr += ar;
      }
      flush(g.end, false);
      y = rowY;
    }
  }

  return { boxes, headers, totalH: Math.max(0, y - GAP), months };
});

/** 可视窗口上下少量预渲染，避免进入屏幕时闪现空白 */
const overscan = computed(() => Math.min(400, viewportH.value * 0.35));

/** 首个底边超过 target 的盒子下标（二分） */
function firstBottomAfter(boxes: CellBox[], target: number): number {
  let lo = 0;
  let hi = boxes.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    const b = boxes[m]!;
    if (b.y + b.h <= target) lo = m + 1;
    else hi = m;
  }
  return lo;
}

const visibleRange = computed<{ start: number; end: number }>(() => {
  const boxes = wallLayout.value.boxes;
  if (boxes.length === 0) return { start: 0, end: 0 };
  const relTop = scrollY.value - wallTop.value - overscan.value;
  const relBot = scrollY.value - wallTop.value + viewportH.value + overscan.value;
  const start = firstBottomAfter(boxes, Math.max(0, relTop));
  let end = start;
  while (end < boxes.length && boxes[end]!.y < relBot) end++;
  return { start, end };
});

const visibleBoxes = computed(() =>
  wallLayout.value.boxes.slice(visibleRange.value.start, visibleRange.value.end)
);

const visibleHeaders = computed(() => {
  const relTop = scrollY.value - wallTop.value - overscan.value;
  const relBot = scrollY.value - wallTop.value + viewportH.value + overscan.value;
  return wallLayout.value.headers.filter((h) => h.y + HEADER_H > relTop && h.y < relBot);
});

/** 滚动和拖动期间不发起新请求，停下后只结算最终位置。 */
let ensureTimer: number | undefined;
const scrubIdle = ref(true);
const imgsPaused = ref(false);
/** 已允许挂载的原始缩略图；滚动时保留这些节点，只阻止新位置发起请求 */
const mountedRawThumbs = reactive(new Set<number>());
let lastScrollY = window.scrollY;

function scheduleVisibleLoad(): void {
  if (ensureTimer) window.clearTimeout(ensureTimer);
  ensureTimer = window.setTimeout(() => {
    ensureTimer = undefined;
    loadVisibleRange();
  }, 140);
}

function loadVisibleRange(): void {
  scrubIdle.value = true;
  imgsPaused.value = false;
  const boxes = wallLayout.value.boxes;
  const { start, end } = visibleRange.value;
  if (end <= start || boxes.length === 0) return;
  for (let k = start; k < end; k++) {
    const item = index.value[boxes[k]!.i];
    if (item) mountedRawThumbs.add(item.id);
  }
  ensureRange(boxes[start]!.i, boxes[Math.min(end, boxes.length) - 1]!.i);
}

watch([visibleRange], () => {
  if (scrubbing.value || imgsPaused.value) {
    if (scrubbing.value) scrubIdle.value = false;
    scheduleVisibleLoad();
    return;
  }
  loadVisibleRange();
});

/* ---------------- 滚动 ---------------- */

const showBackTop = ref(false);
let scrollRaf = 0;

function updateScrollState(): void {
  const y = window.scrollY;
  if (y !== lastScrollY) {
    imgsPaused.value = true;
    scheduleVisibleLoad();
  }
  lastScrollY = y;
  scrollY.value = y;
  viewportH.value = window.innerHeight;
  showBackTop.value = window.scrollY > 600;
  const el = wallEl.value;
  if (el) {
    const rect = el.getBoundingClientRect();
    wallTop.value = rect.top + window.scrollY;
    if (Math.abs(rect.width - wallWidth.value) > 0.5) wallWidth.value = rect.width;
  }
}

function onScroll(): void {
  if (scrollRaf) return;
  scrollRaf = window.requestAnimationFrame(() => {
    scrollRaf = 0;
    updateScrollState();
    indicateScrub();
  });
}

/* ---------------- 左侧悬浮日期（悬停/拖动右侧时间轴时显示具体日期） ---------------- */

const dateBadge = ref("");
const dateBadgeVisible = ref(false);
const dateBadgeTop = ref(0);

function dateLabelOfIndex(i: number): string | null {
  const item = index.value[i];
  if (!item) return null;
  if (!item.t) return "未知日期";
  const d = new Date(item.t);
  return Number.isNaN(d.getTime()) ? "未知日期" : dayLabel(d);
}

function backToTop(): void {
  window.scrollTo({ top: 0, behavior: "smooth" });
}

/* ---------------- 右侧时间轴 ---------------- */

const scrubberEl = ref<HTMLElement | null>(null);
const scrubbing = ref(false);
/** 鼠标悬停时突出显示的刻度（月份 key + 像素位置） */
const hoverTick = ref<string | null>(null);
/** 滚动 / 拖动时短暂显示的当前月份气泡 */
const scrubBubble = ref<{ label: string; top: number } | null>(null);
let scrubHideTimer: number | undefined;

const months = computed(() => wallLayout.value.months);
const showTimeline = computed(
  () => sortBy.value === "taken" && months.value.length >= 2 && wallLayout.value.totalH > 0
);

/** 自定义滚动条滑块：按当前滚动位置在照片墙中的比例定位 */
const scrubThumb = computed(() => {
  const totalH = Math.max(1, wallLayout.value.totalH);
  const height = Math.min(100, Math.max(5, (viewportH.value / totalH) * 100));
  const scrollable = Math.max(1, totalH - viewportH.value);
  const frac = Math.min(1, Math.max(0, (scrollY.value - wallTop.value) / scrollable));
  return {
    height: `${height}%`,
    top: `${frac * (100 - height)}%`,
  };
});

/** 当前滚动位置所在的月份 */
const activeMonth = computed<MonthBucket | null>(() => {
  const list = months.value;
  if (list.length === 0) return null;
  const probe = scrollY.value - wallTop.value + viewportH.value * 0.25;
  let cur = list[0]!;
  for (const m of list) {
    if (m.y <= probe) cur = m;
    else break;
  }
  return cur;
});

/** 刻度标签抽稀：年份交界必标，其余按月数均分到 ~14 个 */
const tickMonths = computed(() => {
  const list = months.value;
  const totalH = wallLayout.value.totalH;
  if (totalH <= 0) return [];
  const step = Math.max(1, Math.ceil(list.length / 14));
  let prevYear = "";
  return list
    .map((m, k) => {
      const year = m.key.split("-")[0] ?? "";
      const yearBoundary = year !== prevYear;
      prevYear = year;
      return { m, show: yearBoundary || k % step === 0, top: (m.y / totalH) * 100 };
    })
    .filter((t) => t.show);
});

function indicateScrub(): void {
  if (scrubbing.value || !showTimeline.value) return;
  const m = activeMonth.value;
  if (!m) return;
  showBubble(m.label, null);
}

function showBubble(label: string, clientY: number | null): void {
  const el = scrubberEl.value;
  let top: number;
  if (clientY !== null && el) {
    top = clientY;
  } else if (el) {
    // 非拖动：气泡贴在被虚拟滚动条“Thumb”应在的位置
    const totalH = wallLayout.value.totalH;
    const rect = el.getBoundingClientRect();
    const frac = Math.min(1, Math.max(0, (scrollY.value - wallTop.value) / Math.max(1, totalH - viewportH.value)));
    top = rect.top + frac * rect.height;
  } else {
    return;
  }
  top = Math.min(window.innerHeight - 32, Math.max((el?.getBoundingClientRect().top ?? 64) + 24, top));
  scrubBubble.value = { label, top };
  if (scrubHideTimer) window.clearTimeout(scrubHideTimer);
  if (!scrubbing.value) {
    scrubHideTimer = window.setTimeout(() => (scrubBubble.value = null), 900);
  }
}

/** 时间轴比例位置 → 对应照片的具体日期（按整面墙的内容高度换算） */
function dateLabelAtFraction(frac: number): string | null {
  const boxes = wallLayout.value.boxes;
  if (boxes.length === 0) return null;
  const y = Math.min(1, Math.max(0, frac)) * wallLayout.value.totalH;
  let lo = 0;
  let hi = boxes.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    const b = boxes[m]!;
    if (b.y + b.h <= y) lo = m + 1;
    else hi = m;
  }
  const box = boxes[Math.min(lo, boxes.length - 1)];
  return box ? dateLabelOfIndex(box.i) : null;
}

function showScrubDate(clientY: number): void {
  const el = scrubberEl.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  const frac = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
  const label = dateLabelAtFraction(frac);
  if (!label) return;
  dateBadge.value = label;
  dateBadgeTop.value = Math.min(
    window.innerHeight - 48,
    Math.max(rect.top + 24, clientY)
  );
  dateBadgeVisible.value = true;
}

function hideScrubDate(): void {
  dateBadgeVisible.value = false;
}

function scrubTo(clientY: number): void {
  const el = scrubberEl.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  const frac = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
  const totalH = wallLayout.value.totalH;
  const target = wallTop.value + frac * Math.max(0, totalH - viewportH.value);
  window.scrollTo({ top: target, behavior: "instant" as ScrollBehavior });
  updateScrollState();
  const m = activeMonth.value;
  if (m) showBubble(m.label, clientY);
  showScrubDate(clientY);
}

function onScrubDown(e: PointerEvent): void {
  if (!showTimeline.value) return;
  e.preventDefault();
  scrubbing.value = true;
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  if (scrubHideTimer) window.clearTimeout(scrubHideTimer);
  scrubTo(e.clientY);
}

function onScrubMove(e: PointerEvent): void {
  showScrubDate(e.clientY);
  if (scrubbing.value) {
    scrubTo(e.clientY);
    return;
  }
  // 非拖动：只突出离鼠标最近的那个刻度
  const el = scrubberEl.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  const frac = (e.clientY - rect.top) / rect.height;
  let best: string | null = null;
  let bestDist = Infinity;
  for (const t of tickMonths.value) {
    const d = Math.abs(t.top / 100 - frac);
    if (d < bestDist) {
      bestDist = d;
      best = t.m.key;
    }
  }
  hoverTick.value = best;
}

function onScrubLeave(): void {
  hoverTick.value = null;
  hideScrubDate();
}

function onScrubUp(e: PointerEvent): void {
  if (!scrubbing.value) return;
  scrubbing.value = false;
  // 拖动结束：立刻结算防抖中的详情加载
  if (ensureTimer) {
    window.clearTimeout(ensureTimer);
    ensureTimer = undefined;
    loadVisibleRange();
  }
  if (scrubHideTimer) window.clearTimeout(scrubHideTimer);
  scrubHideTimer = window.setTimeout(() => (scrubBubble.value = null), 900);
  // 触屏松手或鼠标已在时间轴外时隐藏日期
  const el = scrubberEl.value;
  if (e.pointerType === "touch" || !el) {
    hideScrubDate();
    return;
  }
  const rect = el.getBoundingClientRect();
  if (e.clientY < rect.top || e.clientY > rect.bottom) hideScrubDate();
}

/* ---------------- 详情弹窗 ---------------- */

function openDetail(p: Photo): void {
  detail.value = p;
  detailMsg.value = "";
  infoOpen.value = false;
  photoInfo.value = null;
  navDir.value = 0;
  peekVariant.value = null;
  resetZoom();
}

/* ---------------- 详情信息面板（右上角 i 开关，位置信息按需拉取） ---------------- */

const infoOpen = ref(false);
const photoInfo = ref<PhotoInfo | null>(null);
const infoLoading = ref(false);

function toggleInfo(): void {
  infoOpen.value = !infoOpen.value;
  const p = detail.value;
  if (!infoOpen.value || !p) return;
  ensureAmapLoaded();
  loadPhotoInfo();
}

/** 按需从 Immich 实时拉经纬度/路径（本地无缓存） */
function loadPhotoInfo(): void {
  const p = detail.value;
  if (!p) return;
  infoLoading.value = true;
  photoInfo.value = null;
  const id = p.id;
  fetchPhotoInfo(id)
    .then((info) => {
      if (detail.value?.id === id) photoInfo.value = info;
    })
    .catch(() => {
      if (detail.value?.id === id) photoInfo.value = null;
    })
    .finally(() => {
      if (detail.value?.id === id) infoLoading.value = false;
    });
}

/* ---------------- 详情翻页（顺序与照片墙一致） ---------------- */

/** 当前详情在索引中的位置；不在索引里（刚被投票移除等）为 -1 */
const detailIndex = computed(() =>
  detail.value ? index.value.findIndex((x) => x.id === detail.value!.id) : -1
);
const hasPrev = computed(() => detailIndex.value > 0);
const hasNext = computed(() => detailIndex.value >= 0 && detailIndex.value < index.value.length - 1);

/** 翻页方向：1 下一张 / -1 上一张 / 0 初次打开（淡入） */
const navDir = ref(0);

/** 翻到相邻照片：缓存命中直接切换，否则按页拉取后切换 */
async function gotoOffset(off: number): Promise<void> {
  const i = detailIndex.value;
  if (i < 0) return;
  const j = i + off;
  if (j < 0 || j >= index.value.length) return;
  let p = detailMap.get(j);
  if (!p) {
    const page = Math.floor(j / PAGE);
    try {
      const res = await fetchPhotos({ ...listParams(), page: page + 1, pageSize: PAGE });
      loadedPages.add(page);
      res.items.forEach((photo, k) => {
        const idx = page * PAGE + k;
        if (idx < index.value.length && index.value[idx]!.id === photo.id) {
          detailMap.set(idx, photo);
        }
      });
      p = detailMap.get(j);
    } catch {
      return;
    }
  }
  if (!p) return;
  const keepInfo = infoOpen.value;
  openDetail(p);
  navDir.value = off;
  if (keepInfo) {
    infoOpen.value = true;
    loadPhotoInfo();
  }
}

/* ---------------- 查看器缩放（双指捏合 / Ctrl+滚轮 / 拖动平移 / 双击） ----------------
 * zoom 作用于装裱图与原图覆盖层（同一 transform）；放大到 >1 时单指拖动平移、
 * 翻页手势暂停，回到 1 时复位。切照片 / 关闭详情时重置。
 */
const vZoom = ref(1);
const panX = ref(0);
const panY = ref(0);
const viewerEl = ref<HTMLElement | null>(null);

const zoomTransform = computed(() =>
  vZoom.value <= 1 ? undefined : `translate(${panX.value}px, ${panY.value}px) scale(${vZoom.value})`
);

function resetZoom(): void {
  vZoom.value = 1;
  panX.value = 0;
  panY.value = 0;
}

/** 以 (fx,fy) 为焦点缩放（transform-origin 为各自元素中心，内容均居中于查看器，直接用查看器中心） */
function zoomAt(fx: number, fy: number, ratio: number): void {
  const el = viewerEl.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const nz = Math.min(6, Math.max(1, vZoom.value * ratio));
  if (nz === vZoom.value) return;
  const r = nz / vZoom.value;
  panX.value = fx - cx - (fx - cx - panX.value) * r;
  panY.value = fy - cy - (fy - cy - panY.value) * r;
  vZoom.value = nz;
  if (nz === 1) {
    panX.value = 0;
    panY.value = 0;
  }
}

/** Ctrl+滚轮（含触控板双指捏合，浏览器上报为 ctrl+wheel）缩放；需非 passive 监听才能 preventDefault */
function onViewerWheel(e: WheelEvent): void {
  if (!e.ctrlKey) return;
  e.preventDefault();
  zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0018));
}

/** 双击：放大到 2.5x（点击处为焦点） / 还原 */
function onViewerDblclick(e: MouseEvent): void {
  if ((e.target as HTMLElement).closest("button, .viewer-info")) return;
  // 触屏的轻点双击已处理过（原生 dblclick 紧随其后），忽略避免重复缩放
  if (Date.now() - lastDoubleTapAt < 400) return;
  zoomAt(e.clientX, e.clientY, vZoom.value > 1 ? 1 / vZoom.value : 2.5);
}

/* 触摸滑动翻页：水平位移超过 60px 且主导方向为水平时触发；放大时单指拖动为平移 */
let swipeX = 0;
let swipeY = 0;
let swiping = false;

const viewerPointers = new Map<number, { x: number; y: number }>();
/** 双指上一次间距（>0 表示正处于捏合中） */
let pinchPrev = 0;
/** 单指平移的上一次位置 */
let panLast: { x: number; y: number } | null = null;
/** 上一次轻点的时间与位置（触屏双击检测） */
let lastTap: { t: number; x: number; y: number } = { t: 0, x: 0, y: 0 };
/** 手动双击刚处理完的时间戳：抑制紧随其后的原生 dblclick，防止还原后又被放大 */
let lastDoubleTapAt = 0;

function onViewerPointerDown(e: PointerEvent): void {
  if ((e.target as HTMLElement).closest("button, .viewer-info")) return;
  (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  viewerPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (viewerPointers.size === 2) {
    const [a, b] = [...viewerPointers.values()] as [{ x: number; y: number }, { x: number; y: number }];
    pinchPrev = Math.hypot(a.x - b.x, a.y - b.y);
    swiping = false;
    panLast = null;
    return;
  }
  swipeX = e.clientX;
  swipeY = e.clientY;
  swiping = true;
  panLast = { x: e.clientX, y: e.clientY };
}

function onViewerPointerMove(e: PointerEvent): void {
  const p = viewerPointers.get(e.pointerId);
  if (!p) return;
  p.x = e.clientX;
  p.y = e.clientY;
  if (viewerPointers.size === 2) {
    const [a, b] = [...viewerPointers.values()] as [{ x: number; y: number }, { x: number; y: number }];
    const dist = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinchPrev > 0 && dist > 0) {
      zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, dist / pinchPrev);
    }
    pinchPrev = dist;
    return;
  }
  // 单指：已放大时拖动平移（此时不翻页）
  if (vZoom.value > 1 && panLast) {
    panX.value += e.clientX - panLast.x;
    panY.value += e.clientY - panLast.y;
    panLast = { x: e.clientX, y: e.clientY };
  }
}

function onViewerPointerUp(e: PointerEvent): void {
  viewerPointers.delete(e.pointerId);
  if (viewerPointers.size === 1) {
    // 双指退回单指：清捏合基准，剩余手指转为平移起点
    pinchPrev = 0;
    const rest = [...viewerPointers.values()][0];
    panLast = rest ? { x: rest.x, y: rest.y } : null;
    if (rest) {
      swipeX = rest.x;
      swipeY = rest.y;
    }
    return;
  }
  if (pinchPrev > 0) {
    // 捏合结束：不触发轻点/翻页
    pinchPrev = 0;
    swiping = false;
    panLast = null;
    return;
  }
  if (!swiping) return;
  swiping = false;
  panLast = null;
  const dx = e.clientX - swipeX;
  const dy = e.clientY - swipeY;
  // 轻点（位移很小）
  if (Math.abs(dx) < 10 && Math.abs(dy) < 10) {
    // 双击还原 / 双击放大（触屏不一定触发 dblclick，手动检测）
    const nowT = Date.now();
    if (
      lastTap.t > 0 &&
      nowT - lastTap.t < 320 &&
      Math.abs(e.clientX - lastTap.x) < 30 &&
      Math.abs(e.clientY - lastTap.y) < 30
    ) {
      lastTap.t = 0;
      lastDoubleTapAt = Date.now();
      zoomAt(e.clientX, e.clientY, vZoom.value > 1 ? 1 / vZoom.value : 2.5);
      return;
    }
    lastTap = { t: nowT, x: e.clientX, y: e.clientY };
    // 放大时禁用点击切换原图（避免平移后的轻点误触）
    if (vZoom.value > 1) return;
    cyclePeek();
    return;
  }
  // 放大时横向位移已被用作平移，不翻页
  if (vZoom.value > 1) return;
  if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy)) return;
  void gotoOffset(dx < 0 ? 1 : -1);
}

/** 位置行：城市/省/国 + 经纬度（都没有则 null） */
const locationText = computed<string | null>(() => {
  const i = photoInfo.value;
  if (!i) return null;
  const place = [i.city ?? i.state, i.country].filter((x) => x && x.trim() !== "");
  const parts: string[] = [];
  if (place.length > 0) parts.push(place.join("，"));
  if (i.latitude != null && i.longitude != null) {
    parts.push(`${i.latitude.toFixed(5)}, ${i.longitude.toFixed(5)}`);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
});

/** 拍摄点 GCJ-02 坐标 [lng, lat]：vue-amap 的 center/position 与静态瓦片计算共用 */
const infoMapCenter = computed<[number, number] | null>(() => {
  const i = photoInfo.value;
  if (!i || i.latitude == null || i.longitude == null) return null;
  return wgs84ToGcj02(i.longitude, i.latitude);
});

/** 静态瓦片兜底：缩放 14 级下拍摄点所在 256px 瓦片与瓦片内偏移（CSS 居中 + 图钉） */
const infoMapTile = computed(() => {
  const c = infoMapCenter.value;
  if (!c) return null;
  const [lon, lat] = c;
  const z = 14;
  const n = 2 ** z;
  const x = ((lon + 180) / 360) * n;
  const latRad = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  const tileX = Math.floor(x);
  const tileY = Math.floor(y);
  const sub = ((tileX + tileY) % 4) + 1;
  return {
    url: `https://webrd0${sub}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x=${tileX}&y=${tileY}&z=${z}`,
    offX: (x - tileX) * 256,
    offY: (y - tileY) * 256,
  };
});

/** 全屏查看器照片框：按装裱后宽高比贴合，限制在视口内（四周留白） */
const modalArtStyle = computed((): Record<string, string> => {
  const p = detail.value;
  if (!p) return {};
  const c = p.instruction?.crop;
  const cw = c?.width ?? 1;
  const ch = c?.height ?? 1;
  let ar =
    p.width && p.height && p.width > 0 && p.height > 0 ? (p.width * cw) / (p.height * ch) : cw / ch;
  if (!Number.isFinite(ar) || ar <= 0) ar = 1;
  const rot = p.instruction?.rotate ?? 0;
  if (rot === 90 || rot === 270) ar = 1 / ar;
  return {
    aspectRatio: String(ar),
    width: "100%",
    maxHeight: "100%",
    maxWidth: `min(100%, calc((100vh - 32px) * ${ar.toFixed(4)}))`,
  };
});

/* ---------------- 赞 / 踩 ---------------- */

const voting = ref("");

/**
 * 再点一次取消（vote=null）。审核赞 → 直接通过并进入装裱；审核踩 → 淘汰不展示；
 * 装裱踩 → 立即重新装裱。两种投票都会快照进反馈表，供 AI 学习偏好。
 */
async function onVote(p: Photo, target: "audit" | "compose", vote: Vote): Promise<void> {
  const current = target === "audit" ? p.auditVote : p.composeVote;
  const next = current === vote ? null : vote;
  voting.value = `${p.id}-${target}`;
  try {
    const updated = await votePhoto(p.id, target, next);
    // 只同步投票相关字段：服务端在「装裱踩 / 评分赞」后会清空装裱指令并重排，
    // 整条覆盖会让当前卡片/弹窗当场变成无框无字（观感像刷新）。旧装裱先继续展示。
    const votePatch = {
      auditVote: updated.auditVote,
      composeVote: updated.composeVote,
      auditStatus: updated.auditStatus,
    };
    Object.assign(p, votePatch);
    if (detail.value?.id === p.id) Object.assign(detail.value, votePatch);
    void loadStats();
    // 投票可能改变状态/赞踩，与当前筛选不匹配时从索引移除（不打断滚动位置）
    if (!matchesPhotoFilter(updated, photoFilter.value)) removeFromIndex(p.id);
  } catch (e) {
    alert(e instanceof Error ? e.message : "操作失败");
  } finally {
    voting.value = "";
  }
}

/** 从索引中移除一张照片并清空详情缓存（位置全变，重拉当前窗口即可） */
function removeFromIndex(id: number): void {
  index.value = index.value.filter((x) => x.id !== id);
  detailMap.clear();
  loadedPages.clear();
  abortPendingPages();
  const { start, end } = visibleRange.value;
  const boxes = wallLayout.value.boxes;
  if (end > start && boxes.length > 0) {
    ensureRange(boxes[start]!.i, boxes[Math.min(end, boxes.length) - 1]!.i);
  }
}

/** 照片是否符合合并后的筛选条件（与后端 buildWhere 保持一致） */
function matchesPhotoFilter(p: Photo, f: PhotoFilter): boolean {
  switch (f) {
    case "all":
      return true;
    case "passed":
      return p.auditStatus === "passed";
    case "rejected":
      return p.auditStatus === "rejected";
    case "duplicate":
      return p.auditStatus === "duplicate";
    case "pending":
      return (
        p.auditStatus === "pending" || p.auditStatus === "auditing" || p.auditStatus === "failed"
      );
    case "cartoonDone":
      return p.cartoonStatus === "done";
    case "cartoonRunning":
      return p.cartoonStatus === "pending" || p.cartoonStatus === "cartoonizing";
    case "cartoonFailed":
      return p.cartoonStatus === "failed";
    case "cartoonNone":
      return !p.cartoonStatus || p.cartoonStatus === "failed";
    case "liked":
      return p.auditVote === "like" || p.composeVote === "like";
    case "disliked":
      return p.auditVote === "dislike" || p.composeVote === "dislike";
  }
}

/* ---------------- 人工标记（批量 / 详情页切换，均不参与 AI 学习） ---------------- */

const selected = ref<Set<number>>(new Set());
const marking = ref(false);
/** 选择模式：勾选任意一张即进入；清空选择或按 Esc 退出 */
const selectMode = ref(false);

function toggleSelect(p: Photo): void {
  const next = new Set(selected.value);
  if (next.has(p.id)) next.delete(p.id);
  else next.add(p.id);
  selected.value = next;
  selectMode.value = next.size > 0;
  if (!selectMode.value) dragTarget = null;
}

let dragTarget: boolean | null = null;

function applyDrag(p: Photo): void {
  if (dragTarget === null) return;
  const has = selected.value.has(p.id);
  if (has === dragTarget) return;
  const next = new Set(selected.value);
  if (dragTarget) next.add(p.id);
  else next.delete(p.id);
  selected.value = next;
}

function onCellPointerDown(p: Photo, e: PointerEvent): void {
  if (!selectMode.value || e.button !== 0) return;
  if ((e.target as HTMLElement).closest("button, .select-box")) return;
  dragTarget = !selected.value.has(p.id);
  applyDrag(p);
}

function onCellPointerEnter(p: Photo): void {
  if (dragTarget !== null) applyDrag(p);
}

function onCellClick(p: Photo): void {
  if (selectMode.value) return;
  openDetail(p);
}

function selectAllLoaded(): void {
  const next = new Set(selected.value);
  for (const p of detailMap.values()) next.add(p.id);
  selected.value = next;
}

/** 清空选择并退出选择模式（批量条「全不选」与 Esc 共用） */
function clearSelection(): void {
  selected.value = new Set();
  selectMode.value = false;
  dragTarget = null;
}

function onKeydown(e: KeyboardEvent): void {
  if (detail.value) {
    if (e.key === "Escape") detail.value = null;
    else if (e.key === "ArrowLeft") void gotoOffset(-1);
    else if (e.key === "ArrowRight") void gotoOffset(1);
    return;
  }
  if (e.key === "Escape" && selectMode.value) clearSelection();
}

/* ---------------- 看原图 / 漫画原图（按钮或点击画面） ---------------- */

/** 点击画面循环切换：装裱图 → 原图 → 漫画原图（仅已漫画化）→ 装裱图；按钮直接切换 */
const peekVariant = ref<"original" | "cartoon" | null>(null);

/** 图片内容版本号：漫画图随 cartoonedAt 变，原图随 updatedAt 变（与服务端 URL 一致） */
function contentVersion(p: Photo, variant: "original" | "cartoon"): string | null {
  return variant === "cartoon" ? p.cartoonedAt ?? null : p.updatedAt ?? null;
}

/** 占位格直铺的缩略图 URL（索引里的 id + 版本号，与详情 URL 一致可互相命中缓存） */
function rawThumbUrl(item: PhotoIndexItem): string {
  const v = item.v ? `&v=${encodeURIComponent(item.v)}` : "";
  return `/api/assets/${item.id}/image?size=thumbnail${v}`;
}

const peekUrl = computed(() =>
  detail.value && peekVariant.value
    ? assetImageUrl(detail.value.id, peekVariant.value, false, contentVersion(detail.value, peekVariant.value))
    : null
);

/** 点击 / 轻点画面循环切换：装裱图 → 原图 → 漫画原图（仅已漫画化）→ 装裱图 */
function cyclePeek(): void {
  const p = detail.value;
  if (!p) return;
  if (peekVariant.value === null) peekVariant.value = "original";
  else if (peekVariant.value === "original" && p.cartoon) peekVariant.value = "cartoon";
  else peekVariant.value = null;
}

/** 按钮切换：点当前已显示的变体 = 恢复装裱图 */
function togglePeek(v: "original" | "cartoon"): void {
  peekVariant.value = peekVariant.value === v ? null : v;
}

/** 详情页下载直链（服务端按附件下发） */
function downloadUrl(variant: "original" | "cartoon"): string {
  return detail.value
    ? assetImageUrl(detail.value.id, variant, true, contentVersion(detail.value, variant))
    : "";
}

/** 把服务端返回的照片合并回缓存与详情，并在不再匹配筛选时移除 */
function applyUpdated(items: Photo[]): void {
  const remove: number[] = [];
  for (const p of items) {
    if (!matchesPhotoFilter(p, photoFilter.value)) {
      remove.push(p.id);
      continue;
    }
    for (const [idx, old] of detailMap) {
      if (old.id === p.id) detailMap.set(idx, p);
    }
    if (detail.value?.id === p.id) detail.value = p;
  }
  for (const id of remove) removeFromIndex(id);
}

/** 批量标记（勾选）或详情页切换（单张）；只改状态，不写入 AI 学习反馈 */
async function onMark(ids: number[], mark: "passed" | "rejected"): Promise<void> {
  if (marking.value || ids.length === 0) return;
  marking.value = true;
  try {
    const res = await markPhotos(ids, mark);
    applyUpdated(res.items);
    clearSelection();
    void loadStats();
  } catch (e) {
    alert(e instanceof Error ? e.message : "操作失败");
  } finally {
    marking.value = false;
  }
}

function onDetailToggle(mark: "passed" | "rejected"): void {
  const p = detail.value;
  if (!p || p.auditStatus === mark) return;
  void onMark([p.id], mark);
}

function onRegenerateOne(): void {
  runDetailAction("已重新排队（评分 + 装裱）", regeneratePhoto);
}

/** 重新打分 / 重新装裱共用入口 */
function runDetailAction(okText: string, fn: (id: number) => Promise<unknown>): void {
  if (!detail.value) return;
  const id = detail.value.id;
  detailLoading.value = true;
  fn(id)
    .then(() => {
      detailMsg.value = okText;
      void fetchPhoto(id)
        .then((p) => applyUpdated([p]))
        .catch(() => {
          /* 拉取失败也不影响列表位置 */
        });
      void loadStats();
      setTimeout(() => {
        if (detail.value?.id === id) detail.value = null;
      }, 1200);
    })
    .catch((e: unknown) => (detailMsg.value = e instanceof Error ? e.message : "操作失败"))
    .finally(() => (detailLoading.value = false));
}

function cartoonLabel(p: Photo): string | null {
  if (p.cartoon || p.cartoonStatus === "done") return "漫画";
  if (p.cartoonStatus === "pending" || p.cartoonStatus === "cartoonizing") return "漫画化中";
  if (p.cartoonStatus === "failed") return "漫画失败";
  return null;
}

const todayLabel = (() => {
  const d = new Date();
  const week = ["日", "一", "二", "三", "四", "五", "六"];
  return `${d.getMonth() + 1}月${d.getDate()}日 星期${week[d.getDay()]}`;
})();

function statusLabel(p: Photo): string {
  const map: Record<string, string> = {
    pending: "待处理",
    auditing: "审核中",
    passed: "已通过",
    rejected: "已淘汰",
    failed: "失败",
    duplicate: "重复",
  };
  return map[p.auditStatus] ?? p.auditStatus;
}

/* ---------------- 装裱图下载 ---------------- */

const downloading = ref(false);

async function onDownload(): Promise<void> {
  const p = detail.value;
  if (!p || downloading.value) return;
  downloading.value = true;
  detailMsg.value = "";
  try {
    await downloadComposed(p);
  } catch (e) {
    detailMsg.value = e instanceof Error ? e.message : "下载失败";
  } finally {
    downloading.value = false;
  }
}

function endDragSelect(): void {
  dragTarget = null;
  if (selectMode.value && selected.value.size === 0) selectMode.value = false;
}

/* ---------------- 手动漫画化 ---------------- */

const cartoonizing = ref(false);
const cartoonPromptInput = ref("");

async function onCartoonize(): Promise<void> {
  const p = detail.value;
  if (!p || cartoonizing.value) return;
  cartoonizing.value = true;
  detailMsg.value = "";
  try {
    await cartoonizePhoto(p.id, cartoonPromptInput.value);
    p.cartoonStatus = "pending";
    detailMsg.value = "已加入漫画化队列，生成后自动展示漫画图";
  } catch (e) {
    detailMsg.value = e instanceof Error ? e.message : "操作失败";
  } finally {
    cartoonizing.value = false;
  }
}

/* ---------------- 挂载 ---------------- */

let resizeObserver: ResizeObserver | undefined;

onMounted(() => {
  void loadIndex();
  void loadStats();
  void loadQueue();
  fetchSettings()
    .then((s) => (settings.value = s))
    .catch(() => {});
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("pointerup", endDragSelect);
  window.addEventListener("pointercancel", endDragSelect);
  window.addEventListener("keydown", onKeydown);
  window.addEventListener("resize", updateScrollState);
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(() => updateScrollState());
  }
  watch(wallEl, (el) => {
    resizeObserver?.disconnect();
    if (el) {
      wallWidth.value = el.clientWidth;
      resizeObserver?.observe(el);
      updateScrollState();
    }
  });
  // Ctrl+滚轮缩放必须非 passive 才能 preventDefault（Vue 模板事件默认 passive），手动挂到查看器上
  watch(viewerEl, (el, prev) => {
    prev?.removeEventListener("wheel", onViewerWheel);
    el?.addEventListener("wheel", onViewerWheel, { passive: false });
  });
  pollTimer = window.setInterval(() => {
    void loadQueue();
    void loadStats();
  }, 5000);
});

watch([photoFilter, sortBy, sortOrder], () => search());

onBeforeUnmount(() => {
  window.clearInterval(pollTimer);
  if (scrubHideTimer) window.clearTimeout(scrubHideTimer);
  window.removeEventListener("scroll", onScroll);
  window.removeEventListener("pointerup", endDragSelect);
  window.removeEventListener("pointercancel", endDragSelect);
  window.removeEventListener("keydown", onKeydown);
  window.removeEventListener("resize", updateScrollState);
  viewerEl.value?.removeEventListener("wheel", onViewerWheel);
  if (scrollRaf) window.cancelAnimationFrame(scrollRaf);
  if (ensureTimer) window.clearTimeout(ensureTimer);
  resizeObserver?.disconnect();
});
</script>

<template>
  <div class="photos-view">
    <section class="hero">
      <div class="hero-main">
        <p class="hero-date">{{ todayLabel }}</p>
      </div>
      <div class="hero-actions">
        <button class="hero-btn primary" :disabled="syncing" @click="onSync">
          {{ syncing ? "同步中…" : "同步 Immich" }}
        </button>
      </div>
    </section>

    <section v-if="stats || queue" class="overview">
      <div v-if="stats" class="stat-grid">
        <div class="stat-card card">
          <span class="stat-icon accent" aria-hidden="true">
            <svg viewBox="0 0 24 24">
              <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
              <circle cx="8.6" cy="9.4" r="1.5" />
              <path d="M4 16.8l4.6-4.2 3.4 3 3-2.6 5 4" />
            </svg>
          </span>
          <div class="stat-meta">
            <span>照片总数</span>
            <b>{{ stats.total }}</b>
          </div>
        </div>
        <div class="stat-card card">
          <span class="stat-icon ok" aria-hidden="true">
            <svg viewBox="0 0 24 24">
              <circle cx="12" cy="12" r="8.5" />
              <path d="M8.3 12.4l2.6 2.6 4.8-5.2" />
            </svg>
          </span>
          <div class="stat-meta">
            <span>已通过</span>
            <b class="ok">{{ stats.passed }}</b>
          </div>
        </div>
        <div class="stat-card card">
          <span class="stat-icon danger" aria-hidden="true">
            <svg viewBox="0 0 24 24">
              <circle cx="12" cy="12" r="8.5" />
              <path d="M9 9l6 6M15 9l-6 6" />
            </svg>
          </span>
          <div class="stat-meta">
            <span>已淘汰</span>
            <b class="bad">{{ stats.rejected }}</b>
          </div>
        </div>
        <div class="stat-card card">
          <span class="stat-icon info" aria-hidden="true">
            <svg viewBox="0 0 24 24">
              <circle cx="12" cy="12" r="8.5" />
              <path d="M12 7.5V12l3 2" />
            </svg>
          </span>
          <div class="stat-meta">
            <span>待处理</span>
            <b>{{ stats.pending }}</b>
          </div>
        </div>
        <div class="stat-card card">
          <span class="stat-icon muted" aria-hidden="true">
            <svg viewBox="0 0 24 24">
              <rect x="8" y="8" width="11" height="11" rx="2" />
              <path d="M5 15.5V6.5A1.5 1.5 0 0 1 6.5 5h9" />
            </svg>
          </span>
          <div class="stat-meta">
            <span>重复</span>
            <b class="dup">{{ stats.duplicate ?? 0 }}</b>
          </div>
        </div>
        <div class="stat-card card">
          <span class="stat-icon accent" aria-hidden="true">
            <svg viewBox="0 0 24 24">
              <path d="M4 17.5L9 12l3.5 3L20 6.5" />
              <path d="M15 6.5h5v5" />
            </svg>
          </span>
          <div class="stat-meta">
            <span>已构图</span>
            <b>{{ stats.composed }}</b>
          </div>
        </div>
        <div
          v-if="stats.dhashDone != null && stats.dhashDone < stats.total"
          class="stat-card card"
        >
          <span class="stat-icon info" aria-hidden="true">
            <svg viewBox="0 0 24 24">
              <path d="M12 3.5l8.5 4.5-8.5 4.5L3.5 8z" />
              <path d="M3.5 12.5L12 17l8.5-4.5M3.5 16.5L12 21l8.5-4.5" />
            </svg>
          </span>
          <div class="stat-meta">
            <span>相似分析</span>
            <b class="small">{{ stats.dhashDone }}/{{ stats.total }}</b>
          </div>
        </div>
      </div>

      <div v-if="queue" class="queue-row card">
        <div class="queue-items">
          <span class="queue-chip">
            <em>审核队列</em>
            <b v-if="queue.audit.paused" class="paused-tag">已暂停 · {{ queue.audit.pending }} 待</b>
            <b v-else>{{ queue.audit.pending }} 待 / {{ queue.audit.running }} 运行</b>
            <i>并发 {{ queue.audit.concurrency }}</i>
          </span>
          <span class="queue-chip">
            <em>构图队列</em>
            <b v-if="queue.compose.paused" class="paused-tag"
              >已暂停 · {{ queue.compose.pending }} 待</b
            >
            <b v-else>{{ queue.compose.pending }} 待 / {{ queue.compose.running }} 运行</b>
            <i>并发 {{ queue.compose.concurrency }}</i>
          </span>
        </div>
        <router-link class="queue-link" to="/queue">管理队列 →</router-link>
      </div>
    </section>

    <MemoriesOnThisDay />

    <button class="filter-toggle card" @click="filtersOpen = !filtersOpen">
      {{ filtersOpen ? "收起筛选 ▴" : "筛选 / 视图 ▾" }}
    </button>

    <section class="filter-bar card" :class="{ open: filtersOpen }">
      <label>
        状态
        <select v-model="photoFilter">
          <option value="all">全部</option>
          <option value="passed">已通过</option>
          <option value="rejected">已淘汰</option>
          <option value="duplicate">重复</option>
          <option value="pending">待处理</option>
          <option value="cartoonDone">已漫画化</option>
          <option value="cartoonRunning">漫画化中</option>
          <option value="cartoonFailed">漫画化失败</option>
          <option value="cartoonNone">未漫画化</option>
          <option value="liked">已赞</option>
          <option value="disliked">已踩</option>
        </select>
      </label>
      <label>
        开始日期
        <input v-model="startDate" type="date" />
      </label>
      <label>
        结束日期
        <input v-model="endDate" type="date" />
      </label>
      <label>
        排序
        <select v-model="sortBy">
          <option value="taken">拍摄时间</option>
          <option value="audited">评分时间</option>
          <option value="composed">装裱时间</option>
          <option value="cartooned">漫画化时间</option>
        </select>
      </label>
      <label>
        顺序
        <select v-model="sortOrder">
          <option value="desc">新 → 旧</option>
          <option value="asc">旧 → 新</option>
        </select>
      </label>
      <button class="primary" @click="search">查询</button>

      <div class="view-opts">
        <div class="mode-switch" role="group" aria-label="布局模式">
          <button
            :class="{ active: layoutMode === 'justified' }"
            title="按图片宽高比排布（类 immich）"
            @click="layoutMode = 'justified'"
          >自适应</button>
          <button
            :class="{ active: layoutMode === 'uniform' }"
            title="全部按相同大小展示"
            @click="layoutMode = 'uniform'"
          >统一</button>
        </div>
        <div class="zoom-ctl" title="网格缩放">
          <button :disabled="zoom <= 0.5" @click="zoom = Math.max(0.5, +(zoom - 0.15).toFixed(2))">−</button>
          <input v-model.number="zoom" type="range" min="0.5" max="2.2" step="0.05" />
          <button :disabled="zoom >= 2.2" @click="zoom = Math.min(2.2, +(zoom + 0.15).toFixed(2))">＋</button>
        </div>
      </div>
    </section>

    <section v-if="selectMode" class="batch-bar card">
      <span>已选 <b>{{ selected.size }}</b> 张</span>
      <button class="primary" :disabled="marking || selected.size === 0" @click="onMark([...selected], 'passed')">
        标记通过
      </button>
      <button class="danger" :disabled="marking || selected.size === 0" @click="onMark([...selected], 'rejected')">
        标记淘汰
      </button>
      <button :disabled="marking" @click="selectAllLoaded">全选</button>
      <button :disabled="marking" @click="clearSelection">全不选</button>
      <span class="hint">按住拖动可连续圈选，Esc 退出；人工标记只改状态，不作为 AI 学习样本</span>
    </section>

    <section v-if="loadingIndex" class="state">加载中…</section>
    <section v-else-if="error && index.length === 0" class="state error">{{ error }}</section>
    <section v-else-if="loaded && index.length === 0" class="state">
      暂无照片，试试「同步 Immich」。
    </section>

    <section
      v-else
      ref="wallEl"
      class="wall"
      :class="{ padded: showTimeline }"
      :style="{ height: `${wallLayout.totalH}px` }"
    >
      <div
        v-for="h in visibleHeaders"
        :key="`h-${h.y}`"
        class="day-header"
        :style="{ transform: `translateY(${h.y}px)` }"
      >{{ h.label }}</div>
      <template v-for="b in visibleBoxes" :key="index[b.i]?.id ?? b.i">
        <div
          v-if="detailMap.get(b.i)"
          class="cell"
          :class="{ selected: selected.has(detailMap.get(b.i)!.id), 'select-mode': selectMode }"
          :style="{
            transform: `translate(${b.x}px, ${b.y}px)`,
            width: `${b.w}px`,
            height: `${b.h}px`,
          }"
          @click="onCellClick(detailMap.get(b.i)!)"
          @pointerdown="onCellPointerDown(detailMap.get(b.i)!, $event)"
          @pointerenter="onCellPointerEnter(detailMap.get(b.i)!)"
        >
          <label class="select-box" @click.stop>
            <input
              type="checkbox"
              :checked="selected.has(detailMap.get(b.i)!.id)"
              @change="toggleSelect(detailMap.get(b.i)!)"
            />
          </label>
          <div class="thumb">
            <ArtFrame :photo="detailMap.get(b.i)!" fit="cover" />
          </div>
          <div class="overlay">
            <p v-if="detailMap.get(b.i)!.totalScore != null">总分 {{ detailMap.get(b.i)!.totalScore }} / 30</p>
            <p v-if="detailMap.get(b.i)!.clarity != null">
              清晰 {{ detailMap.get(b.i)!.clarity }} · 美观 {{ detailMap.get(b.i)!.beauty }} · 故事 {{ detailMap.get(b.i)!.story }}
            </p>
            <p v-if="detailMap.get(b.i)!.reason" class="reason">{{ detailMap.get(b.i)!.reason }}</p>
            <p v-if="detailMap.get(b.i)!.error" class="err">{{ detailMap.get(b.i)!.error }}</p>
          </div>
          <span class="badge" :class="detailMap.get(b.i)!.auditStatus">{{ statusLabel(detailMap.get(b.i)!) }}</span>
          <span
            v-if="cartoonLabel(detailMap.get(b.i)!)"
            class="badge cartoon-badge"
            :class="{ done: detailMap.get(b.i)!.cartoon || detailMap.get(b.i)!.cartoonStatus === 'done' }"
          >
            {{ cartoonLabel(detailMap.get(b.i)!) }}
          </span>
        </div>
        <div
          v-else
          class="cell placeholder"
          :style="{
            transform: `translate(${b.x}px, ${b.y}px)`,
            width: `${b.w}px`,
            height: `${b.h}px`,
          }"
        >
          <!-- 详情 JSON 未到时先按索引里的 id 直接铺缩略图（URL 只依赖 id），
               避免等分页请求时整屏黑格；详情到达后换成完整装裱渲染（同 URL 命中缓存） -->
          <img
            v-if="index[b.i] && ((scrubIdle && !imgsPaused) || mountedRawThumbs.has(index[b.i]!.id))"
            class="cell-raw"
            :src="rawThumbUrl(index[b.i]!)"
            loading="lazy"
            decoding="async"
            alt=""
            draggable="false"
          />
        </div>
      </template>
    </section>

    <!-- 右侧时间轴（类 immich 滚动条） -->
    <div
      v-if="showTimeline"
      ref="scrubberEl"
      class="scrubber"
      :class="{ scrubbing }"
      @pointerdown="onScrubDown"
      @pointermove="onScrubMove"
      @pointerup="onScrubUp"
      @pointercancel="onScrubUp"
      @pointerleave="onScrubLeave"
    >
      <div class="scrub-track" aria-hidden="true">
        <span class="scrub-thumb" :style="scrubThumb" />
      </div>
      <div
        v-for="t in tickMonths"
        :key="t.m.key"
        class="tick"
        :class="{ active: hoverTick === t.m.key }"
        :style="{ top: `${t.top}%` }"
        @pointerdown.stop="onScrubDown"
      >
        <span class="tick-label">{{ t.m.label }}</span>
      </div>
    </div>
    <Transition name="fade">
      <div
        v-if="scrubBubble && !dateBadgeVisible"
        class="scrub-bubble"
        :style="{ top: `${scrubBubble.top}px` }"
      >{{ scrubBubble.label }}</div>
    </Transition>
    <Transition name="fade">
      <div
        v-if="dateBadgeVisible && dateBadge && !detail"
        class="date-badge"
        :style="{ top: `${dateBadgeTop}px` }"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3.5" y="5" width="17" height="15" rx="3" />
          <path d="M3.5 9.5h17M8 3.5v3M16 3.5v3" />
        </svg>
        <span>{{ dateBadge }}</span>
      </div>
    </Transition>

    <Transition name="fade">
      <button v-if="showBackTop" class="back-top" title="回到顶部" @click="backToTop">
        ↑ 顶部
      </button>
    </Transition>

    <Teleport to="body">
      <div
        v-if="detail"
        ref="viewerEl"
        class="viewer"
        :style="{ touchAction: vZoom > 1 ? 'none' : undefined }"
        @pointerdown="onViewerPointerDown"
        @pointermove="onViewerPointerMove"
        @pointerup="onViewerPointerUp"
        @pointercancel="onViewerPointerUp"
        @dblclick="onViewerDblclick"
      >
        <Transition :name="navDir === 0 ? 'img-fade' : navDir > 0 ? 'img-next' : 'img-prev'" mode="out-in">
          <div :key="detail.id" class="viewer-art" :style="[modalArtStyle, { transform: zoomTransform }]">
            <ArtFrame :photo="detail" size="preview" eager />
          </div>
        </Transition>
        <button
          v-if="hasPrev"
          class="viewer-btn viewer-nav prev"
          title="上一张"
          @click.stop="gotoOffset(-1)"
        >‹</button>
        <button
          v-if="hasNext"
          class="viewer-btn viewer-nav next"
          title="下一张"
          @click.stop="gotoOffset(1)"
        >›</button>
        <span class="viewer-name">{{ detail.fileName ?? `照片 #${detail.id}` }}</span>
        <Transition name="fade">
          <!-- 信息面板打开时让出画面：面板层级低于原图覆盖层，同时显示会互相遮挡 -->
          <div v-if="peekUrl && !infoOpen" class="peek-overlay">
            <img class="peek-img" :src="peekUrl" alt="" :style="{ transform: zoomTransform }" draggable="false" />
        <span class="peek-label">{{ peekVariant === "cartoon" ? "漫画原图" : "原图" }}（点击画面或按钮返回装裱图）</span>
          </div>
        </Transition>
        <div class="viewer-topbar">
          <button
            class="viewer-btn viewer-peek-btn"
            :class="{ active: peekVariant === 'original' }"
            title="看原图（再点一次返回装裱图）"
            @click="togglePeek('original')"
          >原图</button>
          <button
            v-if="detail.cartoon"
            class="viewer-btn viewer-peek-btn"
            :class="{ active: peekVariant === 'cartoon' }"
            title="看漫画原图（再点一次返回装裱图）"
            @click="togglePeek('cartoon')"
          >漫画</button>
          <button
            class="viewer-btn"
            :class="{ active: infoOpen }"
            title="详细信息"
            @click="toggleInfo"
          >i</button>
          <button class="viewer-btn" title="关闭" @click="detail = null">×</button>
        </div>
        <Transition name="slide">
          <div v-if="infoOpen" class="viewer-info" @click.stop>
            <header class="viewer-info-head">
              <h3>{{ detail.fileName ?? `照片 #${detail.id}` }}</h3>
            </header>
            <div class="modal-info">
              <template v-if="detail.totalScore != null">
                <p>
                  总分 <b>{{ detail.totalScore }}</b> / 30（清晰 {{ detail.clarity }} ·
                  美观 {{ detail.beauty }} · 故事 {{ detail.story }}）
                </p>
                <p v-if="detail.reason" class="reason">{{ detail.reason }}</p>
              </template>
              <p v-else>尚未评分（{{ statusLabel(detail) }}）</p>
              <p v-if="detail.takenAt" class="dim">
                拍摄于 {{ new Date(detail.takenAt).toLocaleString() }}
              </p>
              <p v-if="infoLoading" class="dim">位置信息加载中…</p>
              <template v-else-if="photoInfo">
                <p v-if="locationText" class="dim">📍 {{ locationText }}</p>
                <p v-else class="dim">无位置信息</p>
                <div v-if="infoMapCenter" class="info-map" title="拍摄地点（高德地图）">
                  <ElAmap
                    v-if="amapEnabled && amapReady"
                    :center="infoMapCenter"
                    :zoom="14"
                    view-mode="2D"
                  >
                    <ElAmapMarker :position="infoMapCenter" />
                  </ElAmap>
                  <template v-else>
                    <img
                      v-if="infoMapTile"
                      :src="infoMapTile.url"
                      :style="{
                        left: `calc(50% - ${infoMapTile.offX}px)`,
                        top: `calc(50% - ${infoMapTile.offY}px)`,
                      }"
                      alt=""
                      draggable="false"
                    />
                    <span class="info-map-pin" />
                  </template>
                  <span class="info-map-attr">© 高德地图</span>
                </div>
                <p v-if="photoInfo.originalPath" class="dim path">{{ photoInfo.originalPath }}</p>
                <p v-if="photoInfo.offline" class="hint">Immich 暂不可达，仅显示本地缓存信息</p>
              </template>
              <p v-if="detail.auditedAt" class="dim">
                评分于 {{ new Date(detail.auditedAt + "Z").toLocaleString() }}
              </p>
              <p v-if="detail.composedAt" class="dim">
                装裱于 {{ new Date(detail.composedAt + "Z").toLocaleString() }}
              </p>
              <p v-if="detail.cartoonedAt" class="dim">
                漫画化于 {{ new Date(detail.cartoonedAt + "Z").toLocaleString() }}
              </p>
              <p v-if="detail.error" class="err">{{ detail.error }}</p>
              <details v-if="detail.instruction" open>
                <summary>构图指令 JSON</summary>
                <pre>{{ JSON.stringify(detail.instruction, null, 2) }}</pre>
              </details>
              <p v-else class="dim">暂无构图指令</p>
              <div v-if="detail.totalScore != null || detail.instruction" class="votes detail-votes">
                <template v-if="detail.totalScore != null">
                  <span class="vote-label">审核</span>
                  <button
                    class="vote-btn"
                    :class="{ active: detail.auditVote === 'like' }"
                    :disabled="voting !== ''"
                    title="赞：直接通过并进入装裱（不再受阈值限制）"
                    @click="onVote(detail, 'audit', 'like')"
                  >赞</button>
                  <button
                    class="vote-btn"
                    :class="{ active: detail.auditVote === 'dislike' }"
                    :disabled="voting !== ''"
                    title="踩：淘汰，不再展示"
                    @click="onVote(detail, 'audit', 'dislike')"
                  >踩</button>
                </template>
                <template v-if="detail.instruction">
                  <span class="vote-label">装裱</span>
                  <button
                    class="vote-btn"
                    :class="{ active: detail.composeVote === 'like' }"
                    :disabled="voting !== ''"
                    @click="onVote(detail, 'compose', 'like')"
                  >赞</button>
                  <button
                    class="vote-btn"
                    :class="{ active: detail.composeVote === 'dislike' }"
                    :disabled="voting !== ''"
                    title="踩后先让 AI 总结学习，再立即重新装裱"
                    @click="onVote(detail, 'compose', 'dislike')"
                  >踩</button>
                </template>
                <span class="hint">审核：赞 = 直接通过并装裱，踩 = 淘汰不展示；装裱：踩 = 立即重做。赞/踩都会成为 AI 的学习样本</span>
              </div>
              <div class="votes">
                <span class="vote-label">人工标记</span>
                <button
                  class="vote-btn"
                  :class="{ active: detail.auditStatus === 'passed' }"
                  :disabled="marking"
                  title="手动标记为通过并进入装裱（不参与 AI 学习）"
                  @click="onDetailToggle('passed')"
                >通过</button>
                <button
                  class="vote-btn"
                  :class="{ active: detail.auditStatus === 'rejected' }"
                  :disabled="marking"
                  title="手动标记为淘汰（不参与 AI 学习）"
                  @click="onDetailToggle('rejected')"
                >淘汰</button>
                <span class="hint">人工标记只改状态，不会作为 AI 学习样本</span>
              </div>
              <div
                v-if="detail.instruction && detail.auditStatus === 'passed'"
                class="votes cartoon-box"
              >
                <span class="vote-label">漫画化</span>
                <input
                  v-model="cartoonPromptInput"
                  class="cartoon-input"
                  placeholder="画风（可空，如：吉卜力水彩风）"
                  :disabled="cartoonizing || detail.cartoonStatus === 'pending' || detail.cartoonStatus === 'cartoonizing'"
                />
                <button
                  class="vote-btn"
                  :disabled="cartoonizing || detail.cartoonStatus === 'pending' || detail.cartoonStatus === 'cartoonizing'"
                  @click="onCartoonize"
                >
                  {{
                    detail.cartoonStatus === "pending" || detail.cartoonStatus === "cartoonizing"
                      ? "漫画化中…"
                      : detail.cartoon
                        ? "重新生成漫画图"
                        : "生成漫画图"
                  }}
                </button>
                <span v-if="detail.cartoon" class="hint">已生成，轮播与下载均使用漫画图</span>
                <span v-else-if="detail.cartoonStatus === 'failed'" class="err">
                  上次漫画化失败{{ detail.error ? `：${detail.error}` : "" }}
                </span>
              </div>
              <div class="actions">
                <button
                  :disabled="detailLoading"
                  @click="runDetailAction('已重新排队打分', reauditPhoto)"
                >
                  重新打分
                </button>
                <button
                  :disabled="detailLoading || detail.auditStatus !== 'passed'"
                  :title="detail.auditStatus !== 'passed' ? '只有审核通过的照片才能重新装裱' : ''"
                  @click="runDetailAction('已重新排队装裱', recomposePhoto)"
                >
                  重新装裱
                </button>
                <button class="primary" :disabled="detailLoading" @click="onRegenerateOne">
                  全部重做
                </button>
                <button
                  :disabled="downloading"
                  title="按装裱指令（裁剪/题字/装饰，漫画化照片带漫画效果）渲染并下载 JPEG"
                  @click="onDownload"
                >
                  {{ downloading ? "渲染中…" : "下载装裱图" }}
                </button>
                <a
                  class="download-link"
                  :href="downloadUrl('original')"
                  title="下载 Immich 原始文件（保留原始格式）"
                  >下载原图</a
                >
                <a
                  v-if="detail.cartoon"
                  class="download-link"
                  :href="downloadUrl('cartoon')"
                  title="下载漫画化生成的 JPEG"
                  >下载漫画原图</a
                >
                <span v-if="detailMsg" class="hint">{{ detailMsg }}</span>
              </div>
            </div>
          </div>
        </Transition>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.photos-view {
  padding: 24px 28px 56px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
  max-width: 100%;
  overflow-x: clip;
}
.hero {
  position: relative;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  flex-wrap: wrap;
  padding: 26px 28px;
  border-radius: var(--radius-lg);
  background:
    radial-gradient(120% 160% at 100% 0%, rgba(255, 255, 255, 0.22), transparent 55%),
    linear-gradient(115deg, #a5851d 0%, #c9a227 48%, #e0bc44 100%);
  color: #1b1508;
  box-shadow: 0 14px 34px rgba(201, 162, 39, 0.2);
}
.hero-main {
  min-width: 0;
}
.hero-date {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  letter-spacing: 0.04em;
  opacity: 0.85;
}
.hero-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.hero-btn {
  padding: 9px 18px;
  border-radius: 10px;
  font-size: 13.5px;
  font-weight: 500;
  color: #1b1508;
  background: rgba(255, 255, 255, 0.26);
  border: 1px solid rgba(0, 0, 0, 0.1);
  box-shadow: none;
}
.hero-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.4);
  border-color: rgba(0, 0, 0, 0.16);
}
.hero-btn.primary {
  background: #12161f;
  border-color: #12161f;
  color: #f4e8c4;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.2);
}
.hero-btn.primary:hover:not(:disabled) {
  background: #1b2230;
  border-color: #1b2230;
}
.overview {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  max-width: 100%;
}
.stat-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(176px, 1fr));
  gap: 12px;
  min-width: 0;
  max-width: 100%;
}
.stat-card {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  padding: 14px 16px;
  transition: border-color 0.18s, transform 0.18s;
}
.stat-card:hover {
  border-color: var(--border-strong);
  transform: translateY(-1px);
}
.stat-icon {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  flex: none;
  border-radius: 11px;
  background: var(--bg-softer);
  color: var(--text-dim);
}
.stat-icon svg {
  width: 20px;
  height: 20px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.stat-icon.accent {
  background: var(--accent-soft);
  color: var(--accent);
}
.stat-icon.ok {
  background: rgba(108, 201, 143, 0.12);
  color: var(--ok);
}
.stat-icon.danger {
  background: rgba(224, 108, 108, 0.12);
  color: var(--danger);
}
.stat-icon.info {
  background: rgba(98, 168, 232, 0.12);
  color: var(--info);
}
.stat-meta {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  flex: 1;
}
.stat-meta span {
  font-size: 12.5px;
  color: var(--text-dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.stat-meta b {
  font-size: 20px;
  font-weight: 700;
  line-height: 1.15;
  color: var(--text);
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.01em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.stat-meta b.small {
  font-size: 15px;
  line-height: 1.5;
}
.stat-meta b.ok {
  color: var(--ok);
}
.stat-meta b.bad {
  color: var(--danger);
}
.stat-meta b.dup {
  color: var(--text-dim);
}
.queue-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 11px 16px;
}
.queue-items {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.queue-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 12px;
  border-radius: 999px;
  background: var(--bg-softer);
  border: 1px solid var(--border);
  color: var(--text-dim);
  font-size: 12.5px;
  white-space: nowrap;
}
.queue-chip em {
  font-style: normal;
  color: var(--text);
  font-weight: 500;
}
.queue-chip b {
  color: var(--text);
  font-weight: 600;
}
.queue-chip i {
  font-style: normal;
  opacity: 0.65;
  margin-left: 2px;
}
.queue-chip b.paused-tag {
  color: var(--accent);
}
.queue-link {
  color: var(--accent);
  white-space: nowrap;
  padding: 5px 12px;
  border-radius: 999px;
  border: 1px solid var(--accent-line);
  background: var(--accent-soft);
  font-size: 12.5px;
}
.queue-link:hover {
  background: var(--accent);
  color: var(--accent-on);
  border-color: var(--accent);
}
.filter-toggle {
  display: none;
  padding: 10px 16px;
  text-align: left;
  color: var(--text-dim);
}
.filter-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 10px 14px;
  padding: 14px 18px;
  align-items: center;
}
.filter-bar label {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--text-dim);
  font-size: 13px;
}
.filter-bar select,
.filter-bar input[type="date"] {
  padding: 6px 10px;
  font-size: 13px;
}
.view-opts {
  display: flex;
  align-items: center;
  gap: 16px;
  margin-left: auto;
  flex-wrap: wrap;
}
.mode-switch {
  display: flex;
  border: 1px solid var(--border);
  border-radius: 999px;
  overflow: hidden;
  background: var(--bg);
  padding: 2px;
}
.mode-switch button {
  border: none;
  border-radius: 999px;
  padding: 4px 14px;
  background: transparent;
  color: var(--text-dim);
  font-size: 13px;
}
.mode-switch button:hover:not(:disabled) {
  background: transparent;
  color: var(--text);
}
.mode-switch button.active {
  background: var(--accent);
  color: var(--accent-on);
  font-weight: 600;
  box-shadow: 0 2px 8px rgba(201, 162, 39, 0.22);
}
.zoom-ctl {
  display: flex;
  align-items: center;
  gap: 6px;
}
.zoom-ctl button {
  padding: 2px 10px;
  line-height: 1.2;
  border-radius: 999px;
}
.zoom-ctl input[type="range"] {
  width: 110px;
  padding: 0;
  accent-color: var(--accent);
  background: transparent;
  border: none;
  box-shadow: none;
}
.hint {
  color: var(--text-dim);
  font-size: 13px;
}
.state {
  padding: 60px;
  text-align: center;
  color: var(--text-dim);
}
.state.error {
  color: var(--danger);
}

/* ---------------- 虚拟照片墙 ---------------- */

.wall {
  position: relative;
}
/* 给右侧时间轴让位 */
.wall.padded {
  margin-right: 34px;
}
.day-header {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 38px;
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 600;
  font-size: 14px;
  letter-spacing: 0.02em;
  color: var(--text);
  pointer-events: none;
}
.day-header::before {
  content: "";
  width: 3px;
  height: 14px;
  border-radius: 2px;
  background: var(--accent);
}
.cell {
  position: absolute;
  top: 0;
  left: 0;
  overflow: hidden;
  cursor: pointer;
  border-radius: 8px;
  background: var(--bg-soft);
  border: 1px solid var(--border);
  transition: border-color 0.18s ease, box-shadow 0.18s ease;
}
.cell:hover {
  border-color: var(--accent-line);
  box-shadow: var(--shadow);
  z-index: 2;
}
.cell.placeholder {
  background: var(--bg-softer);
  border: none;
  animation: pulse 1.6s ease-in-out infinite;
}
/* 详情未到先铺的原图缩略图：与装裱后同为 cover 填充，替换时无跳动 */
.cell-raw {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
@keyframes pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.55;
  }
}
.thumb {
  width: 100%;
  height: 100%;
  background: var(--thumb-bg);
}
.thumb :deep(.art-frame) {
  height: 100%;
}
.overlay {
  position: absolute;
  z-index: 2;
  inset: auto 0 0 0;
  padding: 24px 12px 10px;
  background: linear-gradient(transparent, rgba(0, 0, 0, 0.85));
  color: #e6e8ee;
  opacity: 0;
  transition: opacity 0.2s;
  font-size: 12px;
  line-height: 1.5;
}
.overlay p {
  margin: 0;
}
.cell:hover .overlay {
  opacity: 1;
}
/* 触屏没有 hover：选择模式下也需要能看到角标，保持 overlay 隐藏即可 */
.votes {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
  flex-wrap: wrap;
}
.vote-label {
  color: rgba(230, 232, 238, 0.7);
  font-size: 11px;
}
.vote-btn {
  padding: 2px 10px;
  font-size: 12px;
  border-radius: 999px;
}
.vote-btn.active {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--accent-on);
  font-weight: 600;
}
.reason {
  color: rgba(230, 232, 238, 0.75);
}
.err {
  color: var(--danger);
}
.badge {
  position: absolute;
  z-index: 3;
  top: 8px;
  right: 8px;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 500;
  letter-spacing: 0.02em;
  background: rgba(8, 9, 12, 0.62);
  color: #e6e8ee;
  border: 1px solid rgba(255, 255, 255, 0.14);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
}
.batch-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  padding: 12px 18px;
  align-items: center;
  position: sticky;
  top: calc(var(--nav-h) + 10px);
  z-index: 20;
  border-color: var(--accent-line);
  box-shadow: var(--shadow);
}
.select-box {
  position: absolute;
  z-index: 4;
  top: 6px;
  left: 6px;
  padding: 4px;
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.55);
  cursor: pointer;
  line-height: 0;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.15s ease;
}
.cell:hover .select-box,
.cell.select-mode .select-box {
  opacity: 1;
  pointer-events: auto;
}
.select-box input {
  width: 16px;
  height: 16px;
  margin: 0;
  accent-color: var(--accent);
  cursor: pointer;
}
.cell.selected {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent);
}
.cell.select-mode {
  cursor: crosshair;
  user-select: none;
  -webkit-user-select: none;
  touch-action: pan-y;
}
.cell.select-mode .thumb {
  pointer-events: none;
}
.cartoon-badge {
  top: 34px;
  color: var(--text-dim);
}
.cartoon-badge.done {
  color: var(--accent);
  border-color: rgba(232, 180, 120, 0.5);
}
.badge.passed {
  color: var(--ok);
  border-color: rgba(108, 201, 143, 0.5);
}
.badge.rejected {
  color: var(--danger);
  border-color: rgba(224, 108, 108, 0.5);
}
.badge.duplicate {
  color: var(--text-dim);
  border-color: rgba(154, 161, 175, 0.5);
  background: rgba(60, 63, 70, 0.65);
}

/* ---------------- 右侧时间轴 ---------------- */

.scrubber {
  position: fixed;
  right: 0;
  top: var(--nav-h);
  bottom: 0;
  width: 34px;
  z-index: 30;
  touch-action: none;
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
}
.scrub-track {
  position: absolute;
  right: 5px;
  top: 8px;
  bottom: 8px;
  width: 6px;
  border-radius: 999px;
  background: var(--border);
  opacity: 0.55;
  pointer-events: none;
}
.scrub-thumb {
  position: absolute;
  left: 0;
  right: 0;
  border-radius: 999px;
  background: var(--text-dim);
  opacity: 0.75;
  transition: background 0.15s, opacity 0.15s;
}
.scrubber:hover .scrub-track {
  opacity: 0.85;
}
.scrubber:hover .scrub-thumb,
.scrubber.scrubbing .scrub-thumb {
  background: var(--accent);
  opacity: 1;
}
.tick {
  position: absolute;
  right: 14px;
  display: flex;
  align-items: center;
  gap: 6px;
  transform: translateY(-50%);
}
.tick::after {
  content: "";
  width: 8px;
  height: 2px;
  border-radius: 2px;
  background: var(--text-dim);
  opacity: 0.45;
  transition: opacity 0.15s, width 0.15s, background 0.15s;
}
.tick-label {
  font-size: 11px;
  color: var(--text);
  white-space: nowrap;
  opacity: 0;
  transition: opacity 0.15s;
  pointer-events: none;
}
/* 只突出鼠标所在的那个刻度 */
.tick.active .tick-label {
  opacity: 1;
}
.tick.active::after {
  width: 12px;
  opacity: 1;
  background: var(--accent);
}
.scrub-bubble {
  position: fixed;
  right: 40px;
  transform: translateY(-50%);
  z-index: 31;
  padding: 6px 12px;
  border-radius: 8px;
  background: var(--bg-soft);
  border: 1px solid var(--border);
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
  box-shadow: var(--shadow);
  pointer-events: none;
  white-space: nowrap;
}

.date-badge {
  position: fixed;
  right: 44px;
  transform: translateY(-50%);
  z-index: 40;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 6px 13px;
  border-radius: 999px;
  background: var(--nav-bg);
  border: 1px solid var(--accent-line);
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.02em;
  white-space: nowrap;
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  box-shadow: var(--shadow);
  pointer-events: none;
}
.date-badge svg {
  width: 15px;
  height: 15px;
  flex: none;
  fill: none;
  stroke: var(--accent);
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.back-top {
  position: fixed;
  right: 48px;
  bottom: 28px;
  z-index: 50;
  padding: 10px 16px;
  border-radius: 999px;
  background: var(--nav-bg);
  border: 1px solid var(--border);
  color: var(--text);
  backdrop-filter: blur(10px);
  box-shadow: var(--shadow);
}
.back-top:hover {
  border-color: var(--accent);
  color: var(--accent);
}
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.25s ease;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}

/* ---------------- 全屏查看器 ---------------- */

.viewer {
  position: fixed;
  inset: 0;
  z-index: 100;
  background: radial-gradient(120% 100% at 50% 38%, #14161c 0%, #0b0c10 70%);
  display: flex;
  align-items: center;
  justify-content: center;
  /* 纵向滚动交给浏览器，横向滑动留给翻页手势 */
  touch-action: pan-y;
}
.viewer-art {
  max-width: calc(100vw - 32px);
  max-height: calc(100vh - 32px);
  margin: 0 auto;
  padding: 12px;
  border-radius: 14px;
  border: 1px solid rgba(255, 255, 255, 0.06);
  background: radial-gradient(120% 100% at 50% 38%, #23262e 0%, #121419 60%, #0b0c10 100%);
  box-shadow: 0 30px 80px rgba(0, 0, 0, 0.55);
}
.viewer-art :deep(.art-frame) {
  width: 100%;
  height: 100%;
}
/* 翻页切换动画：下一张从右进/向左出，上一张反向，初次打开淡入 */
.img-fade-enter-active {
  transition: opacity 0.2s ease;
}
.img-fade-enter-from {
  opacity: 0;
}
.img-next-enter-active,
.img-next-leave-active,
.img-prev-enter-active,
.img-prev-leave-active {
  transition: transform 0.25s ease, opacity 0.25s ease;
}
.img-next-enter-from {
  transform: translateX(72px);
  opacity: 0;
}
.img-next-leave-to {
  transform: translateX(-72px);
  opacity: 0;
}
.img-prev-enter-from {
  transform: translateX(-72px);
  opacity: 0;
}
.img-prev-leave-to {
  transform: translateX(72px);
  opacity: 0;
}
.viewer-name {
  position: absolute;
  top: 12px;
  left: 16px;
  /* 低于信息面板（z-index 2）：面板全屏覆盖时不会透出重影标题 */
  z-index: 1;
  font-size: 13px;
  color: rgba(230, 232, 238, 0.75);
  text-shadow: 0 1px 4px rgba(0, 0, 0, 0.8);
  pointer-events: none;
}
/* 看原图/漫画图按钮：文字胶囊，沿用 viewer-btn 毛玻璃风格 */
.viewer-btn.viewer-peek-btn {
  width: auto;
  min-width: 52px;
  padding: 0 13px;
  font-size: 13px;
  white-space: nowrap;
  letter-spacing: 0.05em;
}
/* 原图覆盖层：盖在装裱图之上（信息面板 z 2 之下），松开即消失 */
.peek-overlay {
  position: absolute;
  inset: 0;
  z-index: 4;
  background: #060607;
}
.peek-img {
  /* 绝对定位撑满覆盖层 + contain。
     不能用 grid place-items 居中：隐式 auto 轨道会让 width/height:100% 变成不定百分比，
     img 盒退回 intrinsic 尺寸，object-fit 失效，横屏下原图像被「填充」裁切（实测复现） */
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
  user-select: none;
}
.peek-label {
  position: absolute;
  bottom: 14px;
  left: 50%;
  transform: translateX(-50%);
  padding: 4px 12px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.6);
  border: 1px solid var(--border);
  color: rgba(230, 232, 238, 0.75);
  font-size: 12px;
  pointer-events: none;
}
/* 下载直链样式与按钮对齐 */
.download-link {
  padding: 6px 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-softer);
  color: var(--text);
  text-decoration: none;
  font-size: 14px;
  line-height: 1.45;
  transition: border-color 0.15s, color 0.15s, background 0.15s;
}
.download-link:hover {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--accent-soft);
}
.viewer-topbar {
  position: absolute;
  top: 12px;
  right: 16px;
  /* 高于原图覆盖层（z 4）：看原图时「原图/漫画/信息」按钮仍可点 */
  z-index: 5;
  display: flex;
  gap: 8px;
}
.viewer-btn {
  width: 34px;
  height: 34px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: rgba(0, 0, 0, 0.55);
  color: #e6e8ee;
  font-size: 17px;
  line-height: 1;
  padding: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  backdrop-filter: blur(8px);
}
.viewer-btn:hover {
  border-color: var(--accent);
  color: var(--accent);
}
.viewer-btn.active {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--accent-on);
}
.viewer-nav {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  z-index: 1;
  font-size: 24px;
  width: 42px;
  height: 42px;
}
.viewer-nav.prev {
  left: 14px;
}
.viewer-nav.next {
  right: 14px;
}
/* 信息面板打开（桌面）时右箭头会被面板挡住，挪到面板左侧 */
.viewer:has(.viewer-info) .viewer-nav.next {
  right: calc(min(420px, 92vw) + 14px);
}
@media (max-width: 800px) {
  .viewer:has(.viewer-info) .viewer-nav {
    display: none;
  }
}
.viewer-info {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  z-index: 2;
  width: min(420px, 92vw);
  overflow-y: auto;
  overflow-x: hidden;
  padding: 18px 20px 26px;
  background: var(--bg-soft);
  border-left: 1px solid var(--border);
  box-shadow: -16px 0 40px rgba(0, 0, 0, 0.45);
}
.viewer-info-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border);
}
.viewer-info-head h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: 0.01em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* vote-label / reason 的浅色是为照片墙上的深色浮层设计的；
   信息面板是普通卡片背景，需要按主题文字色显示（否则亮色下看不清） */
.viewer-info .vote-label {
  color: var(--text-dim);
}
.viewer-info .reason {
  color: var(--text);
  opacity: 0.85;
}
.slide-enter-active,
.slide-leave-active {
  transition: transform 0.25s ease, opacity 0.25s ease;
}
.slide-enter-from,
.slide-leave-to {
  transform: translateX(100%);
  opacity: 0;
}
.modal-info .path {
  font-size: 12px;
  word-break: break-all;
}
/* 拍摄地点地图（与轮播页一致：可交互高德 / 静态瓦片兜底） */
.info-map {
  position: relative;
  overflow: hidden;
  width: 100%;
  height: 180px;
  margin: 8px 0;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg);
}
.info-map img {
  position: absolute;
  width: 256px;
  height: 256px;
  max-width: none;
  max-height: none;
  user-select: none;
  pointer-events: none;
}
.info-map :deep(.el-vue-amap-container),
.info-map :deep(.el-vue-amap) {
  width: 100%;
  height: 100%;
}
.info-map-pin {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 14px;
  height: 14px;
  transform: translate(-50%, -100%);
  background: var(--accent);
  border: 2px solid #fff;
  border-radius: 50% 50% 50% 0;
  rotate: -45deg;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.5);
}
.info-map-attr {
  position: absolute;
  right: 4px;
  bottom: 2px;
  font-size: 10px;
  color: rgba(0, 0, 0, 0.55);
  background: rgba(255, 255, 255, 0.6);
  padding: 0 4px;
  border-radius: 3px;
}
.modal-info p {
  margin: 6px 0;
}
.modal-info .dim {
  color: var(--text-dim);
}
.modal-info pre {
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 10px;
  font-size: 12px;
  overflow-x: hidden;
  overflow-y: auto;
  max-height: 260px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.modal-info summary {
  cursor: pointer;
  color: var(--text-dim);
  margin-bottom: 6px;
}
.cartoon-box {
  margin-top: 10px;
}
.cartoon-input {
  flex: 1;
  min-width: 140px;
  padding: 4px 10px;
  font-size: 12px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
}
.actions {
  margin-top: 14px;
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

/* ---------------- 移动端 ---------------- */

@media (max-width: 800px) {
  .photos-view {
    padding: 12px 12px 60px;
    gap: 12px;
  }
  .hero {
    padding: 18px 18px;
    border-radius: var(--radius);
  }
  .hero-btn {
    padding: 8px 14px;
  }
  .date-badge {
    right: 32px;
    font-size: 12px;
    padding: 5px 11px;
  }
  .stat-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }
  .stat-card {
    padding: 12px 13px;
    gap: 10px;
  }
  .stat-icon {
    width: 34px;
    height: 34px;
    border-radius: 9px;
  }
  .stat-icon svg {
    width: 17px;
    height: 17px;
  }
  .stat-meta b {
    font-size: 18px;
  }
  .queue-chip {
    font-size: 12px;
  }
  .filter-toggle {
    display: block;
  }
  .filter-bar {
    display: none;
    padding: 12px;
    gap: 10px;
  }
  .filter-bar.open {
    display: flex;
  }
  .filter-bar label {
    width: 100%;
    justify-content: space-between;
  }
  .filter-bar label input,
  .filter-bar label select {
    flex: 1;
    max-width: 220px;
  }
  .view-opts {
    margin-left: 0;
    width: 100%;
    justify-content: space-between;
  }
  .wall.padded {
    margin-right: 22px;
  }
  .scrubber {
    width: 24px;
  }
  .tick-label {
    display: none;
  }
  .scrub-bubble {
    right: 30px;
  }
  .day-header {
    font-size: 13px;
  }
  .back-top {
    right: 34px;
    bottom: 20px;
  }
  /* 手机竖屏：信息面板全屏覆盖，赞踩优先露出 */
  .viewer-info {
    width: 100vw;
    border-left: none;
  }
  .modal-info {
    display: flex;
    flex-direction: column;
  }
  .detail-votes {
    order: -1;
  }
}
</style>
