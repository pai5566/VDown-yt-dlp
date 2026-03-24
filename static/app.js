// ── State ──
let currentInfo = null;
let selectedFormatId = null;
let currentUrl = '';
let pollInterval = null;

// ── Cookie File Upload ──
async function uploadCookieFile(input) {
  if (!input.files.length) return;
  const file = input.files[0];
  const label = document.getElementById('cookie-file-label');
  label.textContent = '上传中…';
  try {
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch('/api/upload_cookies', { method: 'POST', body: fd });
    const data = await res.json();
    if (data.ok) {
      document.getElementById('cookie-file').value = data.path;
      label.textContent = '✓ ' + file.name;
      label.style.color = 'var(--green)';
      showToast('✅ Cookies 文件已加载', 'success');
    } else {
      throw new Error(data.error);
    }
  } catch(e) {
    label.textContent = '上传失败';
    label.style.color = 'var(--red)';
  }
}

async function syncBrowserCookies() {
  const browser = document.getElementById('cookies-browser').value;
  if (!browser) { showToast('请先在左侧选择要同步的浏览器 (Chrome/Edge)', 'error'); return; }
  
  const btn = document.getElementById('sync-btn');
  const label = document.getElementById('cookie-file-label');
  const originalText = btn.textContent;
  
  btn.disabled = true;
  btn.textContent = '正在同步...';
  label.textContent = '同步中...';
  
  try {
    const res = await fetch('/api/sync_browser', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ browser })
    });
    const data = await res.json();
    if (data.ok) {
      document.getElementById('cookie-file').value = data.path;
      label.textContent = '✓ 已同步 ' + (browser === 'chrome' ? 'Chrome' : 'Edge');
      label.style.color = 'var(--green)';
      showToast('✅ 浏览器 Cookie 同步成功 (已绕过锁定)', 'success');
    } else {
      throw new Error(data.error);
    }
  } catch (e) {
    label.textContent = '同步失败';
    label.style.color = 'var(--red)';
    showToast('❌ ' + e.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = originalText;
  }
}

// ── Tab Switching ──
function switchTab(name) {
  document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
  document.querySelectorAll('.nav-item').forEach(b => b.classList.remove('active'));
  document.getElementById('tab-' + name).classList.add('active');
  document.getElementById('nav-' + name).classList.add('active');
}

// ── Toast ──
function showToast(msg, type = '') {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'toast show ' + type;
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('show'), 3500);
}

// ── Paste ──
async function pasteUrl() {
  try {
    const text = await navigator.clipboard.readText();
    document.getElementById('url-input').value = text.trim();
  } catch {
    showToast('无法访问剪贴板，请手动粘贴 (Ctrl+V)', 'error');
  }
}

// ── Loading overlay ──
function setLoading(state) {
  document.getElementById('loading-overlay').classList.toggle('show', state);
  document.getElementById('fetch-btn').disabled = state;
}

// ── Fetch Video Info ──
async function fetchInfo() {
  const url = document.getElementById('url-input').value.trim();
  if (!url) { showToast('请输入视频链接', 'error'); return; }

  const proxy = document.getElementById('proxy-input').value.trim();
  const cookies_from_browser = document.getElementById('cookies-browser').value;
  const cookie_file = document.getElementById('cookie-file').value.trim();
  setLoading(true);

  try {
    const res = await fetch('/api/info', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, proxy, cookies_from_browser, cookie_file })
    });
    const data = await res.json();
    if (!res.ok || data.error) throw new Error(data.error || '获取失败');

    currentInfo = data;
    currentUrl = url;
    openModal(data);
  } catch (e) {
    showToast('❌ ' + e.message, 'error');
  } finally {
    setLoading(false);
  }
}

// ── Modal ──
function openModal(info) {
  document.getElementById('modal-title').textContent = info.title;
  document.getElementById('modal-uploader').textContent = info.uploader || '';
  document.getElementById('modal-duration').textContent = info.duration ? '⏱ ' + info.duration : '';
  document.getElementById('modal-platform').textContent = info.platform || '';

  const thumb = document.getElementById('modal-thumb');
  thumb.src = info.thumbnail || '';
  thumb.style.display = info.thumbnail ? '' : 'none';

  // Build format list
  const list = document.getElementById('format-list');
  list.innerHTML = '';

  // Add a "best" option at the top
  const bestFormats = [
    { format_id: 'bestvideo+bestaudio/best', resolution: '自动最高', ext: 'mp4', vcodec: 'h264', acodec: 'aac', size: '—', label: '自动最高画质 (推荐)' },
    ...info.formats.slice(0, 16)
  ];

  const defaultQuality = document.getElementById('default-quality').value;
  selectedFormatId = info.best_format || defaultQuality;

  bestFormats.forEach(f => {
    const item = document.createElement('div');
    item.className = 'format-item' + (f.format_id === selectedFormatId ? ' selected' : '');
    item.dataset.formatId = f.format_id;

    const hasAudio = f.acodec && f.acodec !== 'none';
    const audioTag = hasAudio ? '' : ' 🔇';
    const codecInfo = [f.ext.toUpperCase(), f.tbr ? f.tbr + 'kbps' : ''].filter(Boolean).join(' · ');

    item.innerHTML = `
      <div class="format-radio"></div>
      <div class="format-info">
        <div class="format-res">${f.resolution}${audioTag}</div>
        <div class="format-details">${codecInfo || f.size}</div>
      </div>`;
    item.onclick = () => selectFormat(f.format_id);
    list.appendChild(item);
  });

  document.getElementById('modal-overlay').classList.add('open');
}

function selectFormat(fmtId) {
  selectedFormatId = fmtId;
  document.querySelectorAll('.format-item').forEach(el => {
    el.classList.toggle('selected', el.dataset.formatId === fmtId);
  });
}

function closeModal() {
  document.getElementById('modal-overlay').classList.remove('open');
}

// ── Start Download ──
async function startDownload() {
  if (!currentUrl || !selectedFormatId) return;

  closeModal();

  const proxy = document.getElementById('proxy-input').value.trim();
  const cookies_from_browser = document.getElementById('cookies-browser').value;
  const cookie_file = document.getElementById('cookie-file').value.trim();

  try {
    const res = await fetch('/api/download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: currentUrl,
        format_id: selectedFormatId,
        title: currentInfo?.title || currentUrl,
        thumbnail: currentInfo?.thumbnail || '',
        proxy,
        cookies_from_browser,
        cookie_file
      })
    });
    const data = await res.json();
    if (data.error) throw new Error(data.error);

    showToast('✅ 已加入下载队列', 'success');
    document.getElementById('url-input').value = '';
    document.getElementById('empty-state')?.remove();
    startPolling();
  } catch (e) {
    showToast('❌ ' + e.message, 'error');
  }
}

// ── Settings ──
async function loadSettings() {
  try {
    const res = await fetch('/api/settings');
    const data = await res.json();
    if (data.download_dir) {
      document.getElementById('download-dir-input').value = data.download_dir;
    }
  } catch (e) {
    console.error('Failed to load settings:', e);
  }
}

async function saveSettings() {
  const download_dir = document.getElementById('download-dir-input').value.trim();
  if (!download_dir) { showToast('路径不能为空', 'error'); return; }

  try {
    const res = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ download_dir })
    });
    const data = await res.json();
    if (data.ok) {
      showToast('✅ 设置已保存', 'success');
      document.getElementById('download-dir-input').value = data.download_dir;
    } else {
      throw new Error(data.error);
    }
  } catch (e) {
    showToast('❌ ' + e.message, 'error');
  }
}

// ── Open Download Folder ──
async function openFolder() {
  await fetch('/api/open_folder');
  showToast('📁 已打开下载目录', 'success');
}

// ── Clear Done ──
async function clearDone() {
  const tasks = await getTasks();
  const doneTasks = tasks.filter(t => t.status === 'done' || t.status === 'error');
  await Promise.all(doneTasks.map(t => fetch('/api/tasks/' + t.id, { method: 'DELETE' })));
  renderTasks(tasks.filter(t => t.status !== 'done' && t.status !== 'error'));
  showToast('已清除完成任务');
}

async function deleteTask(id) {
  await fetch('/api/tasks/' + id, { method: 'DELETE' });
  document.getElementById('task-' + id)?.remove();
  updateStats(await getTasks());
  checkEmpty();
}

// ── Polling ──
function startPolling() {
  if (pollInterval) return;
  pollInterval = setInterval(async () => {
    const tasks = await getTasks();
    renderTasks(tasks);
    const anyActive = tasks.some(t => t.status === 'pending' || t.status === 'downloading' || t.status === 'merging');
    if (!anyActive && tasks.length > 0) {
      clearInterval(pollInterval);
      pollInterval = null;
    }
  }, 800);
}

async function getTasks() {
  try {
    const res = await fetch('/api/tasks');
    return await res.json();
  } catch { return []; }
}

// ── Render Tasks ──
function renderTasks(tasks) {
  const queue = document.getElementById('queue');

  tasks.forEach(task => {
    let card = document.getElementById('task-' + task.id);
    if (!card) {
      card = createCard(task);
      // Remove empty state if it exists
      document.getElementById('empty-state')?.remove();
      queue.prepend(card);
    }
    updateCard(card, task);
  });

  updateStats(tasks);
}

function statusLabel(s) {
  const map = { pending: '等待中', downloading: '下载中', merging: '合并中', done: '完成', error: '失败' };
  return map[s] || s;
}

function createCard(task) {
  const card = document.createElement('div');
  card.className = 'task-card';
  card.id = 'task-' + task.id;

  const thumbHtml = task.thumbnail
    ? `<img class="task-thumb" src="${escHtml(task.thumbnail)}" alt="" onerror="this.style.display='none';this.nextElementSibling.style.display='flex'">`
    : '';
  const thumbPlaceholder = `<div class="task-thumb-placeholder" ${task.thumbnail ? 'style="display:none"' : ''}>
    <svg viewBox="0 0 24 24" fill="none"><rect x="2" y="2" width="20" height="20" rx="3" stroke="currentColor" stroke-width="1.5"/><path d="M10 8l6 4-6 4V8z" fill="currentColor"/></svg>
  </div>`;

  card.innerHTML = `
    ${thumbHtml}${thumbPlaceholder}
    <div class="task-info">
      <div class="task-title">${escHtml(task.title)}</div>
      <div class="task-meta">
        <span class="task-status-badge status-${task.status}">${statusLabel(task.status)}</span>
        <span class="task-speed">—</span>
        <span class="task-eta"></span>
      </div>
      <div class="task-progress-row">
        <div class="progress-bar-bg"><div class="progress-bar-fill" style="width:0%"></div></div>
        <span class="progress-label">0%</span>
      </div>
    </div>
    <div class="task-actions">
      <button class="task-action-btn" onclick="deleteTask('${task.id}')" title="删除">
        <svg viewBox="0 0 24 24" fill="none"><polyline points="3 6 5 6 21 6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M19 6l-1 14H6L5 6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M10 11v6M14 11v6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M9 6V4h6v2" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
      </button>
    </div>`;
  return card;
}

function updateCard(card, task) {
  // Status badge
  const badge = card.querySelector('.task-status-badge');
  badge.className = 'task-status-badge status-' + task.status;
  badge.textContent = statusLabel(task.status);

  // Speed & ETA
  const speed = card.querySelector('.task-speed');
  const eta = card.querySelector('.task-eta');
  if (task.status === 'downloading') {
    speed.textContent = task.speed || '';
    eta.textContent = task.eta ? '剩余 ' + task.eta : '';
  } else if (task.status === 'merging') {
    speed.textContent = '合并视频…';
    eta.textContent = '';
  } else if (task.status === 'done') {
    speed.textContent = task.total || '';
    eta.textContent = '✓';
  } else if (task.status === 'error') {
    speed.textContent = task.error ? task.error.slice(0, 60) : '下载失败';
    eta.textContent = '';
  }

  // Progress bar
  const fill = card.querySelector('.progress-bar-fill');
  const label = card.querySelector('.progress-label');
  const pct = task.percent_num || 0;
  fill.style.width = pct + '%';
  label.textContent = task.percent || '0%';

  // Color class
  fill.classList.remove('done', 'error');
  if (task.status === 'done') fill.classList.add('done');
  if (task.status === 'error') fill.classList.add('error');
}

function updateStats(tasks) {
  const total = tasks.length;
  const done = tasks.filter(t => t.status === 'done').length;
  const dl = tasks.filter(t => t.status === 'downloading' || t.status === 'pending' || t.status === 'merging').length;
  const err = tasks.filter(t => t.status === 'error').length;

  document.getElementById('task-count').textContent = `共 ${total} 个任务`;
  document.getElementById('done-count').textContent = `✓ 完成 ${done}`;
  document.getElementById('downloading-count').textContent = `↓ 下载中 ${dl}`;
  document.getElementById('error-count').textContent = `✕ 失败 ${err}`;
}

function checkEmpty() {
  const queue = document.getElementById('queue');
  if (!queue.querySelector('.task-card')) {
    const empty = document.createElement('div');
    empty.className = 'empty-state'; empty.id = 'empty-state';
    empty.innerHTML = `<div class="empty-icon"><svg viewBox="0 0 24 24" fill="none"><path d="M12 3v12m0 0l-4-4m4 4l4-4" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M3 17v3a1 1 0 001 1h16a1 1 0 001-1v-3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></div>
      <p>粘贴视频链接，开始下载</p><p class="empty-sub">支持 YouTube、B站、Twitter/X、抖音等 1000+ 平台</p>`;
    queue.appendChild(empty);
  }
}

function escHtml(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// ── Init: load existing tasks and settings on page load ──
(async () => {
  await loadSettings();
  const tasks = await getTasks();
  if (tasks.length > 0) {
    document.getElementById('empty-state')?.remove();
    renderTasks(tasks);
    const anyActive = tasks.some(t => t.status === 'pending' || t.status === 'downloading' || t.status === 'merging');
    if (anyActive) startPolling();
  }
})();
