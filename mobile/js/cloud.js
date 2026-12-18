// Universal Cloud Accounts, Recovery Code Reset, Guest Merge & JSON Backup UI for E-Sugoroku.
import {
  DEFAULT_COLLECTION,
  getProfileSnapshot,
  applyProfileSnapshot,
  exportProfileBackupJson,
  parseImportedProfileBackup,
  onProfileSaved,
} from './state.js';

const BOARD_NAMES = [
  '壱・東海道五十三次',
  '弐・百種怪談',
  '参・武将決集',
  '肆・源氏善悪',
];

const SLOTS = [
  { id: 'autosave', label: '自动云存档 (Auto-Save)', isAuto: true },
  { id: 'slot1', label: '手动存档槽 01' },
  { id: 'slot2', label: '手动存档槽 02' },
  { id: 'slot3', label: '手动存档槽 03' },
];

function resolveApiUrl(apiPath) {
  const rel = String(apiPath || '').replace(/^\/+/, '');
  if (typeof window !== 'undefined' && window.location) {
    try {
      return new URL(rel, window.location.href).toString();
    } catch {
      // fall back
    }
  }
  return '/' + rel;
}

async function apiJson(url, options = {}) {
  const res = await fetch(resolveApiUrl(url), {
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    ...options,
  });
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('application/json')) {
    const err = new Error('Cloud backend unavailable');
    err.status = res.status || 503;
    throw err;
  }
  const data = await res.json();
  if (!res.ok) {
    const err = new Error(data?.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function isInsecureRemoteHttp() {
  if (typeof window === 'undefined' || !window.location) return false;
  const proto = window.location.protocol;
  const host = window.location.hostname;
  if (proto === 'https:') return false;
  return host !== 'localhost' && host !== '127.0.0.1' && host !== '::1';
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function hasGuestProgress(snapshot) {
  if (!snapshot) return false;
  const totalMatches = snapshot.records?.totalMatches || 0;
  const unlockedExtra = (snapshot.collection?.length || 0) > DEFAULT_COLLECTION.length;
  const hasAchievements = (snapshot.achievements?.length || 0) > 0;
  return totalMatches > 0 || unlockedExtra || hasAchievements;
}

function formatDate(iso) {
  try {
    return new Date(iso).toLocaleString('zh-CN', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso || '';
  }
}

export function initCloudAccountUI({ onProfileApplied } = {}) {
  if (typeof document === 'undefined') return;
  const btnAccount = document.getElementById('btn-account');
  const modal = document.getElementById('account-saves-modal');
  if (!btnAccount || !modal) return;

  const state = {
    cloudAvailable: false,
    storageMode: null,
    user: null,
    saves: [],
    syncStatus: 'idle',
    authTab: 'login',
    busy: false,
    errorMsg: null,
    noticeMsg: null,
    pendingRecoveryCode: null,
    copiedCode: false,
    mergePrompt: null,
    cloudSyncPaused: false,
    autoSaveTimer: null,
    lastSyncedJson: '',
  };

  function updateTopbarButton() {
    if (state.user) {
      const dot =
        state.syncStatus === 'saving'
          ? '⏳'
          : state.syncStatus === 'error'
          ? '⚠️'
          : '☁️';
      btnAccount.textContent = `${dot} ${state.user.username}`;
      btnAccount.classList.add('cloud-signed-in');
    } else {
      btnAccount.textContent = state.cloudAvailable
        ? '☁️ 账号・云存档'
        : '💾 存档备份';
      btnAccount.classList.remove('cloud-signed-in');
    }
  }

  async function refreshSaves() {
    const res = await apiJson('/api/saves', { method: 'GET' });
    state.saves = res.saves || [];
    return state.saves;
  }

  async function saveToSlot(slot, snapshot, label = '') {
    state.syncStatus = 'saving';
    updateTopbarButton();
    try {
      const res = await apiJson(`/api/saves/${slot}`, {
        method: 'PUT',
        body: JSON.stringify({ state: snapshot, label }),
      });
      const summary = res.save;
      state.saves = [
        summary,
        ...state.saves.filter((s) => s.slot !== slot),
      ].sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
      state.syncStatus = 'saved';
      if (slot === 'autosave') {
        state.lastSyncedJson = JSON.stringify(snapshot);
      }
      updateTopbarButton();
      return summary;
    } catch (err) {
      state.syncStatus = 'error';
      updateTopbarButton();
      throw err;
    }
  }

  async function loadFromSlot(slot) {
    const res = await apiJson(`/api/saves/${slot}`, { method: 'GET' });
    const applied = applyProfileSnapshot(res.save.state);
    state.lastSyncedJson = JSON.stringify(applied);
    if (typeof onProfileApplied === 'function') {
      onProfileApplied(applied);
    }
    return applied;
  }

  function evaluateMergePrompt(cloudSaves) {
    const localSnap = getProfileSnapshot();
    const localHas = hasGuestProgress(localSnap);
    const primaryCloud =
      cloudSaves.find((s) => s.slot === 'autosave') || cloudSaves[0] || null;

    if (localHas && primaryCloud) {
      state.mergePrompt = { kind: 'conflict', cloudTarget: primaryCloud };
      state.cloudSyncPaused = true;
    } else if (localHas && !primaryCloud) {
      state.mergePrompt = { kind: 'upload_guest' };
      state.cloudSyncPaused = true;
    } else if (!localHas && primaryCloud) {
      state.mergePrompt = { kind: 'resume_cloud', cloudTarget: primaryCloud };
      state.cloudSyncPaused = false;
    } else {
      state.mergePrompt = null;
      state.cloudSyncPaused = false;
    }
  }

  function openModal() {
    modal.classList.remove('hidden');
    renderModal();
  }

  function closeModal() {
    if (!state.mergePrompt) {
      state.cloudSyncPaused = false;
    }
    modal.classList.add('hidden');
  }

  function renderModal() {
    const localSnap = getProfileSnapshot();
    const localCards = Number(localSnap.collection?.length) || 13;
    const localMatches = Number(localSnap.records?.totalMatches) || 0;
    const localWins = Number(localSnap.records?.wins) || 0;

    let bodyHtml = '';

    if (state.cloudAvailable && isInsecureRemoteHttp()) {
      bodyHtml += `<div class="cloud-alert cloud-alert-error">🔒 当前为非 HTTPS 连接。云账号登录与跨设备存档需要 HTTPS 才能安全保存会话 Cookie，请通过 HTTPS 访问本站。</div>`;
    }
    if (state.errorMsg) {
      bodyHtml += `<div class="cloud-alert cloud-alert-error">⚠️ ${escapeHtml(state.errorMsg)}</div>`;
    }
    if (state.noticeMsg) {
      bodyHtml += `<div class="cloud-alert cloud-alert-ok">✅ ${escapeHtml(state.noticeMsg)}</div>`;
    }

    if (state.pendingRecoveryCode) {
      bodyHtml += `
        <div class="cloud-card cloud-card-recovery">
          <div class="cloud-card-head">
            <strong>🔑 一次性密码找回恢复码</strong>
            <button type="button" class="cloud-link-btn" data-action="dismiss-recovery">我已保存</button>
          </div>
          <p class="cloud-help">请立即截图或复制保存这串恢复码。它仅显示这一次，若以后忘记密码可凭此自助重置。</p>
          <div class="cloud-code-row">
            <code>${escapeHtml(state.pendingRecoveryCode)}</code>
            <button type="button" class="action-btn secondary" data-action="copy-recovery">${state.copiedCode ? '✓ 已复制' : '复制'}</button>
          </div>
        </div>
      `;
    }

    if (state.user && state.mergePrompt) {
      if (state.mergePrompt.kind === 'conflict') {
        const ct = state.mergePrompt.cloudTarget;
        bodyHtml += `
          <div class="cloud-card cloud-card-merge">
            <div class="cloud-card-head"><strong>🔀 检测到本地游客进度与云端存档</strong></div>
            <p class="cloud-help">在恢复自动云同步前，请选择你要保留哪一份进度（避免误覆盖）：</p>
            <div class="cloud-compare-grid">
              <div class="cloud-compare-box">
                <div class="cloud-compare-title">本地浏览器进度</div>
                <div>锦绘 ${localCards}/36 枚 · 对局 ${localMatches} 场（胜 ${localWins}）</div>
              </div>
              <div class="cloud-compare-box cloud-compare-box-cloud">
                <div class="cloud-compare-title">云端存档 (${escapeHtml(ct.slot)})</div>
                <div>锦绘 ${Number(ct.unlockedCards) || 0}/36 枚 · 对局 ${Number(ct.totalMatches) || 0} 场（胜 ${Number(ct.wins) || 0}）</div>
              </div>
            </div>
            <div class="cloud-btn-row">
              <button type="button" class="action-btn primary" data-action="merge-load" data-slot="${escapeHtml(ct.slot)}" ${state.busy ? 'disabled' : ''}>读取云端存档</button>
              <button type="button" class="action-btn secondary" data-action="merge-upload" ${state.busy ? 'disabled' : ''}>保留本地并覆盖云端</button>
            </div>
          </div>
        `;
      } else if (state.mergePrompt.kind === 'upload_guest') {
        bodyHtml += `
          <div class="cloud-card cloud-card-merge">
            <div class="cloud-card-head"><strong>☁️ 是否同步本地游客进度到云端？</strong></div>
            <p class="cloud-help">当前浏览器已有本地进度（锦绘 ${localCards}/36 枚 · 对局 ${localMatches} 场）。是否立即同步到自动云存档？</p>
            <div class="cloud-btn-row">
              <button type="button" class="action-btn primary" data-action="merge-upload" ${state.busy ? 'disabled' : ''}>同步本地进度到云端</button>
              <button type="button" class="action-btn secondary" data-action="merge-dismiss" ${state.busy ? 'disabled' : ''}>暂不</button>
            </div>
          </div>
        `;
      } else if (state.mergePrompt.kind === 'resume_cloud') {
        const ct = state.mergePrompt.cloudTarget;
        bodyHtml += `
          <div class="cloud-card cloud-card-merge">
            <div class="cloud-card-head"><strong>☁️ 发现云端存档</strong></div>
            <p class="cloud-help">云端已有进度（锦绘 ${Number(ct.unlockedCards) || 0}/36 枚 · 对局 ${Number(ct.totalMatches) || 0} 场 · ${escapeHtml(BOARD_NAMES[ct.boardIdx] || BOARD_NAMES[0])}）。是否立即读取？</p>
            <div class="cloud-btn-row">
              <button type="button" class="action-btn primary" data-action="merge-load" data-slot="${escapeHtml(ct.slot)}" ${state.busy ? 'disabled' : ''}>立即读取云存档</button>
              <button type="button" class="action-btn secondary" data-action="merge-dismiss" ${state.busy ? 'disabled' : ''}>稍后</button>
            </div>
          </div>
        `;
      }
    }

    if (!state.cloudAvailable) {
      bodyHtml += `
        <div class="cloud-card">
          <div class="cloud-card-head"><strong>📜 本地浏览器存档模式（纯静态托管）</strong></div>
          <p class="cloud-help">当前站点未连接云存档后端。你的锦绘收藏、护符配置与战绩会自动保存在本机浏览器，也可通过下方 JSON 备份跨设备迁移。</p>
        </div>
      `;
    } else if (!state.user) {
      bodyHtml += `
        <div class="cloud-tabs">
          <button type="button" class="cloud-tab ${state.authTab === 'login' ? 'active' : ''}" data-tab="login">登录</button>
          <button type="button" class="cloud-tab ${state.authTab === 'register' ? 'active' : ''}" data-tab="register">注册账号</button>
          <button type="button" class="cloud-tab ${state.authTab === 'reset' ? 'active' : ''}" data-tab="reset">找回密码</button>
        </div>
        <form id="cloud-auth-form" class="cloud-form">
          <label class="cloud-field">
            <span>用户名（3–24 位字母/数字/下划线）</span>
            <input name="username" type="text" required minlength="3" maxlength="24" autocomplete="username" placeholder="例如 hokusai_01" />
          </label>
          ${
            state.authTab === 'reset'
              ? `<label class="cloud-field">
                  <span>注册时保存的一次性恢复码</span>
                  <input name="recoveryCode" type="text" required placeholder="XXXX-XXXX-XXXX-XXXX" />
                </label>`
              : ''
          }
          <label class="cloud-field">
            <span>${state.authTab === 'reset' ? '新密码（至少 8 位）' : '密码（至少 8 位）'}</span>
            <input name="password" type="password" required minlength="8" maxlength="128" autocomplete="${state.authTab === 'login' ? 'current-password' : 'new-password'}" />
          </label>
          ${
            state.authTab === 'register' || state.authTab === 'reset'
              ? `<label class="cloud-field">
                  <span>确认密码</span>
                  <input name="confirmPassword" type="password" required minlength="8" maxlength="128" autocomplete="new-password" />
                </label>`
              : ''
          }
          <button type="submit" class="action-btn primary cloud-submit-btn" ${state.busy ? 'disabled' : ''}>
            ${
              state.busy
                ? '处理中...'
                : state.authTab === 'register'
                ? '创建账号并开启云存档'
                : state.authTab === 'reset'
                ? '重置密码并登录'
                : '登录读取云存档'
            }
          </button>
        </form>
        <p class="cloud-help">登录为可选项：游客进度仍保存在本机。注册后将获得一次性恢复码与 4 个跨设备云存档槽位。</p>
      `;
    } else {
      const storageLabel =
        state.storageMode === 'postgres' ? 'PostgreSQL 云端数据库' : '服务端本地存储';
      const slotsHtml = SLOTS.map((slotDef) => {
        const existing = state.saves.find((s) => s.slot === slotDef.id);
        const meta = existing
          ? `${escapeHtml(BOARD_NAMES[existing.boardIdx] || BOARD_NAMES[0])} · 锦绘 ${Number(existing.unlockedCards) || 0}/36 · 对局 ${Number(existing.totalMatches) || 0}（胜 ${Number(existing.wins) || 0}）· ${escapeHtml(formatDate(existing.updatedAt))}`
          : '空存档槽';
        return `
          <div class="cloud-slot-card">
            <div class="cloud-slot-info">
              <div class="cloud-slot-title">
                <strong>${escapeHtml(slotDef.label)}</strong>
                ${slotDef.isAuto ? '<span class="cloud-badge">AUTO</span>' : ''}
              </div>
              <div class="cloud-slot-meta">${meta}</div>
            </div>
            <div class="cloud-slot-actions">
              <button type="button" class="action-btn secondary" data-action="save-slot" data-slot="${slotDef.id}" ${state.busy ? 'disabled' : ''}>存档</button>
              ${
                existing
                  ? `<button type="button" class="action-btn primary" data-action="load-slot" data-slot="${slotDef.id}" ${state.busy ? 'disabled' : ''}>读取</button>
                     <button type="button" class="action-btn secondary" data-action="delete-slot" data-slot="${slotDef.id}" ${state.busy ? 'disabled' : ''} title="删除存档">✕</button>`
                  : ''
              }
            </div>
          </div>
        `;
      }).join('');

      bodyHtml += `
        <div class="cloud-user-bar">
          <div>
            <strong>👤 ${escapeHtml(state.user.username)}</strong>
            <div class="cloud-slot-meta">存储引擎：${escapeHtml(storageLabel)} · 当前锦绘 ${localCards}/36 枚</div>
          </div>
          <div class="cloud-btn-row">
            <button type="button" class="action-btn secondary" data-action="refresh-saves" ${state.busy ? 'disabled' : ''}>刷新</button>
            <button type="button" class="action-btn secondary" data-action="logout" ${state.busy ? 'disabled' : ''}>退出登录</button>
          </div>
        </div>
        <div class="cloud-slots-list">${slotsHtml}</div>
      `;
    }

    // Always-available Local JSON Backup
    bodyHtml += `
      <div class="cloud-backup-bar">
        <div>
          <strong>📦 本地 JSON 存档备份</strong>
          <div class="cloud-slot-meta">导出当前锦绘收藏与战绩为 JSON 文件，或从历史备份恢复。</div>
        </div>
        <div class="cloud-btn-row">
          <button type="button" class="action-btn secondary" data-action="export-json">导出存档</button>
          <button type="button" class="action-btn secondary" data-action="import-json">导入存档</button>
          <input id="cloud-import-file" type="file" accept="application/json,.json" style="display:none" />
        </div>
      </div>
    `;

    modal.innerHTML = `
      <div class="modal-panel cloud-modal-panel">
        <div class="modal-header">
          <div>
            <h2 class="modal-title">☁️ 账号与云存档（E-Sugoroku）</h2>
            <p class="modal-subtitle">跨设备同步三十六景锦绘收藏、护符編成与对局战绩</p>
          </div>
          <button type="button" class="modal-close-btn" data-action="close">✕ 关闭</button>
        </div>
        <div class="cloud-modal-body">${bodyHtml}</div>
      </div>
    `;

    // Wire form submit
    const form = modal.querySelector('#cloud-auth-form');
    if (form) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(form);
        const username = String(fd.get('username') || '').trim();
        const password = String(fd.get('password') || '');
        const confirmPassword = String(fd.get('confirmPassword') || '');
        const recoveryCode = String(fd.get('recoveryCode') || '').trim();

        state.errorMsg = null;
        state.noticeMsg = null;

        if (
          (state.authTab === 'register' || state.authTab === 'reset') &&
          password !== confirmPassword
        ) {
          state.errorMsg = '两次输入的密码不一致。';
          renderModal();
          return;
        }

        state.busy = true;
        renderModal();
        try {
          if (state.authTab === 'register') {
            const res = await apiJson('/api/auth/register', {
              method: 'POST',
              body: JSON.stringify({ username, password }),
            });
            state.user = res.user;
            state.storageMode = res.storage || null;
            state.saves = [];
            state.pendingRecoveryCode = res.recoveryCode || null;
            state.noticeMsg = '注册成功！请务必保存下方的一次性恢复码。';
            if (hasGuestProgress(getProfileSnapshot())) {
              state.mergePrompt = { kind: 'upload_guest' };
              state.cloudSyncPaused = true;
            }
          } else if (state.authTab === 'reset') {
            state.cloudSyncPaused = true;
            const res = await apiJson('/api/auth/reset-password', {
              method: 'POST',
              body: JSON.stringify({
                username,
                recoveryCode,
                newPassword: password,
              }),
            });
            state.user = res.user;
            state.storageMode = res.storage || null;
            state.pendingRecoveryCode = res.recoveryCode || null;
            state.noticeMsg = '密码已重置并自动登录，请保存新的恢复码。';
            const list = await refreshSaves();
            evaluateMergePrompt(list);
          } else {
            state.cloudSyncPaused = true;
            const res = await apiJson('/api/auth/login', {
              method: 'POST',
              body: JSON.stringify({ username, password }),
            });
            state.user = res.user;
            state.storageMode = res.storage || null;
            state.noticeMsg = '登录成功。';
            const list = await refreshSaves();
            evaluateMergePrompt(list);
          }
          updateTopbarButton();
        } catch (err) {
          state.cloudSyncPaused = false;
          state.errorMsg = err?.message || '操作失败，请重试。';
        } finally {
          state.busy = false;
          renderModal();
        }
      });
    }

    // Wire JSON import file input
    const fileInput = modal.querySelector('#cloud-import-file');
    if (fileInput) {
      fileInput.addEventListener('change', (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        state.errorMsg = null;
        state.noticeMsg = null;
        if (file.size > 1024 * 1024) {
          state.errorMsg = '存档文件过大（最大支持 1 MB）。';
          renderModal();
          return;
        }
        const reader = new FileReader();
        reader.onload = () => {
          const parsed = parseImportedProfileBackup(String(reader.result || ''));
          if (!parsed.ok) {
            state.errorMsg =
              parsed.error === 'INVALID_JSON'
                ? 'JSON 格式无效，请选择有效的 E-Sugoroku 存档备份文件。'
                : '存档结构校验未通过，无法导入。';
            renderModal();
            return;
          }
          const applied = applyProfileSnapshot(parsed.state);
          state.mergePrompt = null;
          state.cloudSyncPaused = false;
          if (typeof onProfileApplied === 'function') {
            onProfileApplied(applied);
          }
          state.noticeMsg = `已导入本地存档备份（锦绘 ${applied.collection.length}/36 枚）。`;
          renderModal();
        };
        reader.onerror = () => {
          state.errorMsg = '读取所选文件失败。';
          renderModal();
        };
        reader.readAsText(file);
      });
    }
  }

  // Delegated click handler inside modal
  modal.addEventListener('click', async (e) => {
    if (e.target === modal) {
      closeModal();
      return;
    }
    const tabBtn = e.target.closest('[data-tab]');
    if (tabBtn) {
      state.authTab = tabBtn.dataset.tab;
      state.errorMsg = null;
      renderModal();
      return;
    }

    const actionEl = e.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;
    const slot = actionEl.dataset.slot;

    if (action === 'close') {
      closeModal();
      return;
    }
    if (action === 'dismiss-recovery') {
      state.pendingRecoveryCode = null;
      renderModal();
      return;
    }
    if (action === 'copy-recovery' && state.pendingRecoveryCode) {
      try {
        await navigator.clipboard.writeText(state.pendingRecoveryCode);
        state.copiedCode = true;
        renderModal();
        setTimeout(() => {
          state.copiedCode = false;
          if (!modal.classList.contains('hidden')) renderModal();
        }, 2000);
      } catch {
        // ignore clipboard denial
      }
      return;
    }
    if (action === 'export-json') {
      const jsonStr = exportProfileBackupJson();
      const blob = new Blob([jsonStr], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const now = new Date();
      const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
      const a = document.createElement('a');
      a.href = url;
      a.download = `esugoroku-save-${stamp}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      state.noticeMsg = '已导出本地 JSON 存档备份文件。';
      state.errorMsg = null;
      renderModal();
      return;
    }
    if (action === 'import-json') {
      const input = modal.querySelector('#cloud-import-file');
      if (input) input.click();
      return;
    }
    if (action === 'merge-dismiss') {
      state.mergePrompt = null;
      state.cloudSyncPaused = false;
      renderModal();
      return;
    }

    state.busy = true;
    state.errorMsg = null;
    state.noticeMsg = null;
    renderModal();
    try {
      if (action === 'merge-upload') {
        await saveToSlot('autosave', getProfileSnapshot());
        state.mergePrompt = null;
        state.cloudSyncPaused = false;
        state.noticeMsg = '已将本地游客进度同步至自动云存档。';
      } else if (action === 'merge-load' && slot) {
        await loadFromSlot(slot);
        state.mergePrompt = null;
        state.cloudSyncPaused = false;
        state.noticeMsg = `已读取云端存档（${slot}）。`;
      } else if (action === 'save-slot' && slot) {
        await saveToSlot(slot, getProfileSnapshot());
        state.cloudSyncPaused = false;
        state.noticeMsg = `已将当前收藏与战绩保存至 ${slot}。`;
      } else if (action === 'load-slot' && slot) {
        await loadFromSlot(slot);
        state.mergePrompt = null;
        state.cloudSyncPaused = false;
        state.noticeMsg = `已读取云存档（${slot}）。`;
      } else if (action === 'delete-slot' && slot) {
        await apiJson(`/api/saves/${slot}`, { method: 'DELETE' });
        state.saves = state.saves.filter((s) => s.slot !== slot);
        state.noticeMsg = `已清除云存档槽 ${slot}。`;
      } else if (action === 'refresh-saves') {
        await refreshSaves();
        state.noticeMsg = '云存档列表已刷新。';
      } else if (action === 'logout') {
        await apiJson('/api/auth/logout', { method: 'POST' });
        state.user = null;
        state.saves = [];
        state.syncStatus = 'idle';
        state.pendingRecoveryCode = null;
        state.mergePrompt = null;
        state.cloudSyncPaused = false;
        state.noticeMsg = '已退出登录，本地浏览器存档仍会保留。';
        updateTopbarButton();
      }
    } catch (err) {
      state.errorMsg = err?.message || '操作失败，请重试。';
    } finally {
      state.busy = false;
      renderModal();
    }
  });

  btnAccount.addEventListener('click', openModal);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.classList.contains('hidden')) {
      closeModal();
    }
  });

  // Debounced cloud auto-save whenever saveProfile() runs while signed in
  onProfileSaved(() => {
    if (!state.user || !state.cloudAvailable || state.cloudSyncPaused) return;
    const snap = getProfileSnapshot();
    const serialized = JSON.stringify(snap);
    if (serialized === state.lastSyncedJson) return;
    if (state.autoSaveTimer) clearTimeout(state.autoSaveTimer);
    state.autoSaveTimer = setTimeout(() => {
      saveToSlot('autosave', getProfileSnapshot()).catch(() => {});
    }, 2500);
  });

  // Probe cloud backend on startup (degrades cleanly on GitHub Pages)
  (async () => {
    try {
      const res = await apiJson('/api/auth/me', { method: 'GET' });
      state.cloudAvailable = true;
      state.storageMode = res.storage || null;
      state.user = res.user;
      if (state.user) {
        try {
          await refreshSaves();
        } catch {
          // ignore
        }
      }
    } catch {
      state.cloudAvailable = false;
      state.user = null;
    } finally {
      updateTopbarButton();
    }
  })();
}
