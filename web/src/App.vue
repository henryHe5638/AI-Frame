<script setup lang="ts">
import { computed, ref } from "vue";
import { useRoute } from "vue-router";

const route = useRoute();
const isFrame = computed(() => route.path === "/frame" || route.path === "/memories");
const isLogin = computed(() => route.path === "/login");

/* ---------------- 亮 / 暗主题 ---------------- */

const THEME_KEY = "app.theme";

function initialTheme(): "dark" | "light" {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === "dark" || saved === "light") return saved;
  return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

const theme = ref<"dark" | "light">(initialTheme());
document.documentElement.dataset.theme = theme.value;

function toggleTheme(): void {
  theme.value = theme.value === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = theme.value;
  localStorage.setItem(THEME_KEY, theme.value);
}
</script>

<template>
  <div class="layout">
    <nav v-if="!isFrame && !isLogin" class="topnav">
      <router-link to="/" class="brand">
        <span class="brand-mark" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor"
            stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
            <circle cx="8.6" cy="9.4" r="1.5" />
            <path d="M4 16.8l4.6-4.2 3.4 3 3-2.6 5 4" />
          </svg>
        </span>
        <span class="brand-text">
          <b>AI 艺术相框</b>
          <i>让沉睡的记忆重新被看见</i>
        </span>
      </router-link>
      <div class="links">
        <router-link to="/" :class="{ active: route.path === '/' }">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
            <circle cx="8.6" cy="9.4" r="1.5" />
            <path d="M4 16.8l4.6-4.2 3.4 3 3-2.6 5 4" />
          </svg>
          <span>照片墙</span>
        </router-link>
        <router-link to="/queue" :class="{ active: route.path === '/queue' }">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 7h16M4 12h16M4 17h10" />
            <circle cx="19" cy="17" r="1.4" fill="currentColor" stroke="none" />
          </svg>
          <span>队列</span>
        </router-link>
        <router-link to="/memories" :class="{ active: route.path === '/memories' }">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3.5" y="5" width="17" height="15" rx="3" />
            <path d="M3.5 9.5h17M8 3.5v3M16 3.5v3M12 13v4M9.5 14.5h5" />
          </svg>
          <span>那年今日</span>
        </router-link>
        <router-link to="/frame" :class="{ active: route.path === '/frame' }">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3" y="5" width="18" height="14" rx="2.5" />
            <path d="M10 9.4v5.2l4.4-2.6z" fill="currentColor" stroke="none" />
          </svg>
          <span>轮播</span>
        </router-link>
        <router-link to="/settings" :class="{ active: route.path === '/settings' }">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 13.5a7.6 7.6 0 0 0 0-3l1.7-1.3-1.8-3.1-2 .8a7.5 7.5 0 0 0-2.6-1.5L14.4 3h-3.6l-.3 2.4a7.5 7.5 0 0 0-2.6 1.5l-2-.8-1.8 3.1L5.8 10.5a7.6 7.6 0 0 0 0 3l-1.7 1.3 1.8 3.1 2-.8a7.5 7.5 0 0 0 2.6 1.5l.3 2.4h3.6l.3-2.4a7.5 7.5 0 0 0 2.6-1.5l2 .8 1.8-3.1z" />
          </svg>
          <span>设置</span>
        </router-link>
      </div>
      <div class="nav-right">
        <button
          class="btn-icon"
          :title="theme === 'dark' ? '切换到亮色模式' : '切换到暗色模式'"
          @click="toggleTheme"
        >
          <svg v-if="theme === 'dark'" viewBox="0 0 24 24" width="18" height="18" fill="none"
            stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
            <circle cx="12" cy="12" r="4.2" />
            <path d="M12 2.5v2.4M12 19.1v2.4M2.5 12h2.4M19.1 12h2.4M5 5l1.7 1.7M17.3 17.3 19 19M19 5l-1.7 1.7M6.7 17.3 5 19" />
          </svg>
          <svg v-else viewBox="0 0 24 24" width="18" height="18" fill="none"
            stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M20.4 14.2A8.5 8.5 0 0 1 9.8 3.6a8.5 8.5 0 1 0 10.6 10.6Z" />
          </svg>
        </button>
        <span class="nav-avatar" aria-hidden="true">AI</span>
      </div>
    </nav>
    <main class="main">
      <router-view />
    </main>
  </div>
</template>

<style scoped>
.layout {
  min-height: 100%;
  display: flex;
  flex-direction: column;
}
.topnav {
  display: flex;
  align-items: center;
  gap: 26px;
  padding: 0 28px;
  height: var(--nav-h);
  border-bottom: 1px solid var(--border);
  background: var(--nav-bg);
  backdrop-filter: blur(16px) saturate(1.4);
  -webkit-backdrop-filter: blur(16px) saturate(1.4);
  position: sticky;
  top: 0;
  z-index: 10;
}
.brand {
  display: inline-flex;
  align-items: center;
  gap: 11px;
  color: var(--text);
  white-space: nowrap;
  flex: none;
}
.brand:hover {
  color: var(--text);
}
.brand-mark {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  flex: none;
  border-radius: 11px;
  color: var(--accent-on);
  background: linear-gradient(145deg, var(--accent-hover), var(--accent));
  box-shadow: 0 4px 14px rgba(201, 162, 39, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.28);
}
.brand-text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  line-height: 1.2;
}
.brand-text b {
  font-size: 15px;
  font-weight: 700;
  letter-spacing: 0.03em;
}
.brand-text i {
  font-style: normal;
  font-size: 11px;
  color: var(--text-dim);
  letter-spacing: 0.03em;
}
.links {
  display: flex;
  align-items: center;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: none;
  min-width: 0;
}
.links::-webkit-scrollbar {
  display: none;
}
.topnav .links a {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  color: var(--text-dim);
  padding: 8px 14px;
  border-radius: 10px;
  white-space: nowrap;
  font-size: 14px;
  transition: color 0.15s, background 0.15s;
}
.links a svg {
  width: 17px;
  height: 17px;
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.links a:hover {
  color: var(--text);
  background: var(--bg-softer);
}
.links a.active {
  color: var(--accent);
  background: var(--accent-soft);
  font-weight: 600;
}
.nav-right {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
}
.nav-avatar {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: var(--accent);
  background: var(--accent-soft);
  border: 1px solid var(--accent-line);
}
.main {
  flex: 1;
  display: flex;
  flex-direction: column;
}
@media (max-width: 800px) {
  .topnav {
    padding: 0 12px;
    gap: 10px;
  }
  .brand-text {
    display: none;
  }
  .brand-mark {
    width: 34px;
    height: 34px;
    border-radius: 10px;
  }
  .links {
    gap: 2px;
  }
  .topnav .links a {
    padding: 7px 10px;
    font-size: 13px;
  }
  .links a svg {
    display: none;
  }
  .nav-avatar {
    display: none;
  }
}
</style>
