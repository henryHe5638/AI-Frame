<script setup lang="ts">
import { ref } from "vue";
import { useRouter } from "vue-router";
import { login } from "../api";

const router = useRouter();
const username = ref("");
const password = ref("");
const error = ref("");
const loading = ref(false);

async function onSubmit(): Promise<void> {
  error.value = "";
  loading.value = true;
  try {
    await login(username.value.trim(), password.value);
    router.replace("/");
  } catch (e) {
    error.value = e instanceof Error ? e.message : "登录失败";
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <div class="login-view">
    <form class="card login-card" @submit.prevent="onSubmit">
      <div class="login-brand">
        <span class="login-mark" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor"
            stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
            <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
            <circle cx="8.6" cy="9.4" r="1.5" />
            <path d="M4 16.8l4.6-4.2 3.4 3 3-2.6 5 4" />
          </svg>
        </span>
        <h2>AI 艺术相框</h2>
        <p class="login-sub">让沉睡的记忆重新被看见</p>
      </div>
      <label class="row col">
        <span>用户名</span>
        <input v-model="username" autocomplete="username" autofocus />
      </label>
      <label class="row col">
        <span>密码</span>
        <input v-model="password" type="password" autocomplete="current-password" />
      </label>
      <button class="primary big" type="submit" :disabled="loading || !username || !password">
        {{ loading ? "登录中…" : "登录" }}
      </button>
      <p v-if="error" class="error">{{ error }}</p>
    </form>
  </div>
</template>

<style scoped>
.login-view {
  flex: 1;
  display: grid;
  place-items: center;
  padding: 24px;
  background:
    radial-gradient(560px 320px at 50% 18%, rgba(201, 162, 39, 0.12), transparent 70%),
    radial-gradient(700px 420px at 50% 100%, rgba(80, 120, 200, 0.08), transparent 70%);
}
.login-card {
  width: 100%;
  max-width: 380px;
  padding: 34px 28px 30px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow);
}
.login-brand {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}
.login-mark {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: 13px;
  color: var(--accent-on);
  background: linear-gradient(145deg, var(--accent-hover), var(--accent));
  box-shadow: 0 6px 18px rgba(201, 162, 39, 0.32), inset 0 1px 0 rgba(255, 255, 255, 0.28);
}
h2 {
  margin: 4px 0 0;
  text-align: center;
  font-size: 20px;
  letter-spacing: 0.05em;
  color: var(--text);
}
.login-sub {
  margin: 0;
  color: var(--text-dim);
  font-size: 12.5px;
  letter-spacing: 0.05em;
}
.row.col {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.row.col span {
  color: var(--text-dim);
  font-size: 13px;
}
.row.col input {
  padding: 9px 12px;
}
.big {
  padding: 10px 0;
  margin-top: 4px;
}
.error {
  margin: 0;
  color: var(--danger);
  font-size: 13px;
  text-align: center;
}
</style>
