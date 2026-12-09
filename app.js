// Public frontend settings only. Passwords and signing secrets stay server-side.
const CONFIG = {
  workerUrl: 'https://call-backend.0116476089dung.workers.dev',
  recaptchaSiteKey: '6LfEzj4uAAAAAPfWSZ83mZh6H1O40f3OPqG4tDVB'
};

let currentUser = null;
let currentSessionToken = '';
let captchaTicket = '';
let recaptchaWidgetId = null;
let users = [];
let allStudents = [];
let filteredStudents = [];
let localCalled = {};
let localNotes = {};
let pendingNotes = [];
let currentIndex = 0;
let filterMode = 'all';
let saveTimer;
let noteSaveQueue = Promise.resolve();
let currentPage = 'home';

const userStorageKey = (type, userId) => `call_${type}_v3_${encodeURIComponent(userId)}`;
const rememberedSessionKey = 'call_remembered_session_v1';
const pendingNotesStorageKey = userId => userStorageKey('pending_notes', userId);

function readStorage(key) {
  try { return JSON.parse(localStorage.getItem(key) || '{}'); }
  catch { return {}; }
}

function writeStorage() {
  if (!currentUser) return;
  try {
    localStorage.setItem(userStorageKey('called', currentUser.user_id), JSON.stringify(localCalled));
    localStorage.setItem(userStorageKey('notes', currentUser.user_id), JSON.stringify(localNotes));
  } catch {
    setStatus('Trình duyệt không cho lưu trạng thái/ghi chú trên thiết bị này.', true);
  }
}

function persistPendingNotes() {
  if (!currentUser) return false;
  try {
    localStorage.setItem(pendingNotesStorageKey(currentUser.user_id), JSON.stringify(pendingNotes));
    return true;
  } catch {
    return false;
  }
}

function savePendingNote(student, note) {
  const entry = {
    saved_at: new Date().toISOString(),
    username: currentUser?.username || '',
    user_id: currentUser?.user_id || '',
    student_id: student.student_id,
    full_name: student.full_name,
    phone: student.phone,
    note
  };
  const existingIndex = pendingNotes.findIndex(item => item.student_id === entry.student_id);
  if (existingIndex >= 0) pendingNotes[existingIndex] = entry;
  else pendingNotes.push(entry);
  const saved = persistPendingNotes();
  refreshPendingNoteTools();
  return saved;
}

function removePendingNote(studentId) {
  pendingNotes = pendingNotes.filter(item => item.student_id !== studentId);
  persistPendingNotes();
  refreshPendingNoteTools();
}

function refreshPendingNoteTools() {
  const tools = document.getElementById('pendingNoteTools');
  if (!tools) return;
  tools.hidden = pendingNotes.length === 0;
  const download = document.getElementById('downloadPendingNotes');
  if (download) download.textContent = `Tải CSV ghi chú tạm (${pendingNotes.length})`;
}

function csvCell(value) {
  return `"${String(value ?? '').replace(/"/g, '""')}"`;
}

function downloadPendingNotesCsv() {
  if (!pendingNotes.length) return;
  const columns = [
    ['saved_at', 'Thời gian lưu tạm'], ['username', 'Tài khoản'], ['user_id', 'Mã tài khoản'],
    ['student_id', 'Mã SV'], ['full_name', 'Họ và tên'], ['phone', 'Điện thoại'], ['note', 'Ghi chú']
  ];
  const rows = [columns.map(([, title]) => csvCell(title)).join(','), ...pendingNotes.map(note =>
    columns.map(([key]) => csvCell(note[key])).join(',')
  )];
  const blob = new Blob([`\uFEFF${rows.join('\r\n')}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `ghi-chu-chua-dong-bo-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function retryPendingNotes() {
  const retryButton = document.getElementById('retryPendingNotes');
  if (!pendingNotes.length || !retryButton) return;
  retryButton.disabled = true;
  retryButton.textContent = 'Đang đồng bộ…';
  let savedCount = 0;
  for (const item of [...pendingNotes]) {
    try {
      await workerRequest('/api/notes', {
        sessionToken: currentSessionToken,
        studentId: item.student_id,
        note: item.note
      });
      pendingNotes = pendingNotes.filter(note => note.student_id !== item.student_id);
      savedCount += 1;
    } catch (error) {
      setStatus(`Còn ${pendingNotes.length} ghi chú chưa đồng bộ: ${error.message}. Đã lưu tạm trên thiết bị; dùng nút tải CSV trong thẻ hồ sơ.`, true);
      break;
    }
  }
  persistPendingNotes();
  refreshPendingNoteTools();
  retryButton.disabled = false;
  retryButton.textContent = 'Thử đồng bộ lại';
  if (savedCount) setStatus(pendingNotes.length ? `Đã đồng bộ ${savedCount} ghi chú; còn ${pendingNotes.length} ghi chú trong hàng đợi.` : `Đã đồng bộ ${savedCount} ghi chú lên Sheet.`);
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[character]));
}

function setStatus(message, isError = false) {
  const status = document.getElementById('status');
  status.textContent = message;
  status.className = isError ? 'status error' : 'status';
  status.hidden = !message;
}

function showLoginError(message) {
  document.getElementById('loginError').textContent = message;
}

function workerEndpoint(path) {
  if (!CONFIG.workerUrl) throw new Error('Điền URL Cloudflare Worker trong CONFIG của app.js.');
  return `${CONFIG.workerUrl.replace(/\/+$/, '')}${path}`;
}

const errorMessages = {
  account_sheet_not_initialized: 'Chưa có tab TaiKhoan hoặc thiếu cột tài khoản. Hãy kiểm tra Google Sheet.',
  invalid_credentials: 'Tài khoản hoặc mật khẩu không đúng, hoặc tài khoản đã bị khóa.',
  login_session_expired: 'Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại.',
  captcha_expired: 'Phiên CAPTCHA đã hết hạn. Hãy tải lại trang và xác nhận CAPTCHA lại.',
  captcha_failed: 'CAPTCHA chưa hợp lệ. Hãy xác nhận lại.',
  sheet_missing_access_column: 'Sheet sinh viên cần có cột “Quyền truy cập” với giá trị là mảng JSON user_id.',
  sheet_missing_call_note_column: 'Sheet sinh viên cần có cột “Ghi chú cuộc gọi” để lưu ghi chú.',
  student_not_accessible: 'Bạn không được cấp quyền ghi chú hồ sơ này.',
  invalid_call_note: 'Ghi chú không hợp lệ hoặc vượt quá giới hạn 5.000 ký tự.',
  student_sheet_empty: 'Tab sinh viên đang trống. Hãy thêm hàng tiêu đề và dữ liệu sinh viên vào Google Sheet.'
};

async function workerRequest(path, payload) {
  const response = await fetch(workerEndpoint(path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'omit',
    cache: 'no-store',
    body: JSON.stringify(payload)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = errorMessages[result.error] || result.detail || `Worker báo lỗi (${response.status}).`;
    const error = new Error(message);
    error.code = result.error || '';
    throw error;
  }
  return result;
}

async function onCaptchaSolved(token) {
  captchaTicket = '';
  const submit = document.getElementById('loginSubmit');
  submit.disabled = true;
  showLoginError('Đang xác minh CAPTCHA...');
  try {
    const result = await workerRequest('/verify-captcha', { token });
    if (!result.success || !result.captchaTicket) throw new Error('Worker không xác nhận được CAPTCHA.');
    captchaTicket = result.captchaTicket;
    document.getElementById('loginError').textContent = 'CAPTCHA hợp lệ. Nhập tài khoản và mật khẩu.';
    submit.disabled = false;
  } catch (error) {
    showLoginError(error.message);
    submit.disabled = true;
    if (window.grecaptcha && recaptchaWidgetId !== null) grecaptcha.reset(recaptchaWidgetId);
  }
}

function onCaptchaExpired() {
  captchaTicket = '';
  document.getElementById('loginSubmit').disabled = true;
  showLoginError('CAPTCHA hết hạn. Vui lòng xác nhận lại.');
}

async function handlePasswordLogin(event) {
  event.preventDefault();
  if (!captchaTicket) {
    showLoginError('Hãy xác nhận CAPTCHA trước khi đăng nhập.');
    return;
  }
  const username = document.getElementById('username').value.trim();
  const passwordInput = document.getElementById('password');
  const password = passwordInput.value;
  const rememberMe = document.getElementById('rememberLogin').checked;
  const submit = document.getElementById('loginSubmit');
  try { localStorage.removeItem(rememberedSessionKey); } catch {}
  submit.disabled = true;
  try {
    showLoginError('Đang kiểm tra tài khoản...');
    const login = await workerRequest('/api/login', { username, password, captchaTicket, rememberMe });
    passwordInput.value = '';
    currentSessionToken = login.sessionToken;
    const result = await workerRequest('/api/students', { sessionToken: currentSessionToken });
    let rememberSaved = true;
    if (rememberMe) {
      try { localStorage.setItem(rememberedSessionKey, currentSessionToken); }
      catch { rememberSaved = false; }
    }
    showDashboard(result);
    if (rememberMe && !rememberSaved) showLoginError('Đăng nhập được nhưng trình duyệt không cho lưu phiên trên thiết bị này.');
  } catch (error) {
    currentSessionToken = '';
    passwordInput.value = '';
    showLoginError(error.message);
  } finally {
    submit.disabled = !captchaTicket;
  }
}

function showDashboard(result) {
  currentUser = result.user;
  allStudents = Array.isArray(result.students) ? result.students : [];
  users = Array.isArray(result.users) ? result.users : [];
  localCalled = readStorage(userStorageKey('called', currentUser.user_id));
  localNotes = readStorage(userStorageKey('notes', currentUser.user_id));
  try {
    const savedPending = JSON.parse(localStorage.getItem(pendingNotesStorageKey(currentUser.user_id)) || '[]');
    pendingNotes = Array.isArray(savedPending) ? savedPending : [];
  } catch { pendingNotes = []; }
  refreshPendingNoteTools();
  for (const student of allStudents) {
    if (localCalled[student.student_id] === undefined && student.called) localCalled[student.student_id] = true;
  }
  writeStorage();
  document.getElementById('accountLabel').textContent = `${currentUser.username} · ${currentUser.user_id} · ${currentUser.role}`;
  document.getElementById('loginPanel').hidden = true;
  document.getElementById('accountHeader').hidden = false;
  document.getElementById('appNav').hidden = false;
  document.getElementById('userPageTab').hidden = currentUser.role !== 'admin';
  document.getElementById('homeUserButton').hidden = currentUser.role !== 'admin';
  document.getElementById('userStat').hidden = currentUser.role !== 'admin';
  updateHomeSummary();
  document.getElementById('loginError').textContent = '';
  setStatus('');
  applyFilters();
  showPage('home');
}

function updateHomeSummary() {
  const calledCount = allStudents.filter(student => Boolean(localCalled[student.student_id])).length;
  document.getElementById('studentTotal').textContent = String(allStudents.length);
  document.getElementById('calledTotal').textContent = String(calledCount);
  document.getElementById('remainingTotal').textContent = String(Math.max(0, allStudents.length - calledCount));
  document.getElementById('accountTotal').textContent = String(users.length);
}

function showPage(page) {
  if (!currentUser) return;
  const allowedPage = page === 'user' && currentUser.role !== 'admin' ? 'home' : page;
  currentPage = ['home', 'call', 'user'].includes(allowedPage) ? allowedPage : 'home';
  document.getElementById('homePage').hidden = currentPage !== 'home';
  document.getElementById('callPage').hidden = currentPage !== 'call';
  document.getElementById('swipeGuide').hidden = currentPage !== 'call' || !window.matchMedia('(max-width: 560px)').matches;
  document.getElementById('callHeader').hidden = currentPage !== 'call';
  document.getElementById('viewer').hidden = currentPage !== 'call';
  document.getElementById('status').hidden = currentPage !== 'call' || !document.getElementById('status').textContent;
  document.getElementById('userAdminPanel').hidden = currentPage !== 'user' || currentUser.role !== 'admin';
  document.querySelectorAll('[data-page]').forEach(button => {
    const active = button.dataset.page === currentPage;
    button.setAttribute('aria-current', active ? 'page' : 'false');
  });
  if (currentPage === 'user') updateUserTable();
  if (currentPage === 'home') updateHomeSummary();
}

async function restoreRememberedSession() {
  let rememberedToken = '';
  try { rememberedToken = localStorage.getItem(rememberedSessionKey) || ''; }
  catch { return; }
  if (!rememberedToken) return;

  document.getElementById('loginSubmit').disabled = true;
  showLoginError('Đang khôi phục phiên đăng nhập...');
  try {
    currentSessionToken = rememberedToken;
    const result = await workerRequest('/api/students', { sessionToken: currentSessionToken });
    showDashboard(result);
  } catch (error) {
    currentSessionToken = '';
    if (error.code === 'login_session_expired') {
      localStorage.removeItem(rememberedSessionKey);
      showLoginError('Phiên đã hết hạn. Hãy đăng nhập lại và xác nhận CAPTCHA.');
    } else {
      showLoginError(`Chưa khôi phục được phiên: ${error.message}`);
    }
  } finally {
    document.getElementById('loginSubmit').disabled = !captchaTicket;
  }
}

function updateUserTable() {
  const body = document.getElementById('userTableBody');
  const visibleUsers = users.filter(user => user.role === 'user');
  body.innerHTML = visibleUsers.length
    ? visibleUsers.map(user => `
    <tr>
      <td><input class="user-access-select" type="checkbox" value="${escapeHtml(user.user_id)}" aria-label="Chọn ${escapeHtml(user.username)}" ${user.active ? '' : 'disabled'}></td>
      <td>${escapeHtml(user.username)}</td>
      <td>${escapeHtml(user.user_id)}</td>
      <td>User</td>
      <td>${user.active ? 'Hoạt động' : 'Đã tắt'}</td>
    </tr>`).join('')
    : '<tr><td colspan="5">Chưa có tài khoản user.</td></tr>';
  body.querySelectorAll('.user-access-select').forEach(input => input.addEventListener('change', updateAccessJson));
  updateAccessJson();
}

function updateAccessJson() {
  const selectedIds = [...document.querySelectorAll('#userTableBody .user-access-select:checked')].map(input => input.value);
  document.getElementById('accessJson').value = JSON.stringify(selectedIds);
  document.getElementById('accessCopyStatus').textContent = '';
}

async function copyAccessJson() {
  const output = document.getElementById('accessJson');
  const status = document.getElementById('accessCopyStatus');
  try {
    await navigator.clipboard.writeText(output.value);
    status.textContent = 'Đã sao chép. Dán vào ô Quyền truy cập trong Sheet.';
  } catch {
    output.focus();
    output.select();
    status.textContent = 'Không tự sao chép được. Nội dung đã chọn, hãy sao chép thủ công.';
  }
}

function setMode(mode) {
  filterMode = mode;
  document.querySelectorAll('[data-filter]').forEach(button => {
    const active = button.dataset.filter === mode;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  applyFilters();
}

function applyFilters() {
  const query = document.getElementById('search').value.toLocaleLowerCase('vi').trim();
  filteredStudents = allStudents.filter(student => {
    if (filterMode === 'uncalled' && localCalled[student.student_id]) return false;
    if (filterMode === 'called' && !localCalled[student.student_id]) return false;
    return [student.full_name, student.student_id, student.phone].some(value => String(value).toLocaleLowerCase('vi').includes(query));
  });
  currentIndex = 0;
  renderCurrent();
}

function renderCurrent(animationDirection = 0) {
  const card = document.getElementById('card');
  const previous = document.getElementById('prevBtn');
  const next = document.getElementById('nextBtn');
  if (!filteredStudents.length) {
    document.getElementById('counter').textContent = currentUser?.role === 'user'
      ? 'Bạn chưa được cấp quyền xem hồ sơ nào trong mục này'
      : 'Không có hồ sơ nào trong mục này';
    card.className = 'card';
    card.innerHTML = '<div style="margin:auto;color:#777">Danh sách trống</div>';
    previous.disabled = next.disabled = true;
    return;
  }
  const student = filteredStudents[currentIndex];
  const isCalled = Boolean(localCalled[student.student_id]);
  const reminderContent = String(student.reminder ?? '').trim() || 'Không có';
  const details = [
    ['Link gọi', student.call_link],
    ['Cơ sở', student.campus],
    ['CCAV', student.ccav],
    ['CCTH', student.ccth],
    ['NCKH', student.nckh],
    ['Số nội dung phải đạt', student.required_content_count],
    ['Số nội dung còn thiếu', student.missing_content_count],
    ['Kiểm tra dữ liệu', student.data_check]
  ].filter(([, value]) => String(value ?? '').trim());
  document.getElementById('counter').textContent = `Sinh viên ${currentIndex + 1} / ${filteredStudents.length}`;
  card.className = `card${isCalled ? ' called' : ''}`;
  card.style.transition = card.style.transform = card.style.opacity = '';
  if (animationDirection) {
    void card.offsetWidth;
    card.classList.add(animationDirection > 0 ? 'swipe-in-from-right' : 'swipe-in-from-left');
  }
  card.innerHTML = `
    <div class="student-content">
      <div class="student-info">
        <div class="msv">MSV: ${escapeHtml(student.student_id)}</div>
        <div class="name">${escapeHtml(student.full_name)} <span class="record-position">(${currentIndex + 1}/${filteredStudents.length})</span></div>
        <div class="phone">${escapeHtml(student.phone)}</div>
        <div class="reminder-summary">Cần nhắc: ${escapeHtml(reminderContent)}</div>
        ${details.length ? `<dl class="student-meta">${details.map(([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`).join('')}</dl>` : ''}
        ${student.source_note ? `<div class="extra-note">Ghi chú: ${escapeHtml(student.source_note)}</div>` : ''}
      </div>
      <div class="edit-note-group">
        <div class="edit-note-label"><span>Ghi chú</span><span class="save-badge" id="saveBadge">Chưa chỉnh sửa</span></div>
        <textarea class="note-input" id="callNote" placeholder="Nhập ghi chú...">${escapeHtml(localNotes[student.student_id] ?? student.call_note ?? '')}</textarea>
      </div>
    </div>
    <div class="actions">
      <a href="tel:${encodeURIComponent(student.phone)}" class="btn-call" id="callLink">Gọi ngay</a>
      <button class="btn-check" id="toggleCalled" type="button">${isCalled ? '✓ Đã gọi (Bấm để bỏ đánh dấu)' : 'Đánh dấu đã gọi'}</button>
      <div class="pending-note-tools" id="pendingNoteTools" ${pendingNotes.length ? '' : 'hidden'}>
        <button class="pending-note-download" id="downloadPendingNotes" type="button">Tải CSV ghi chú tạm (${pendingNotes.length})</button>
        <button class="pending-note-retry" id="retryPendingNotes" type="button">Thử đồng bộ lại</button>
        <span>Ghi chú chưa đồng bộ được lưu tạm trên thiết bị này.</span>
      </div>
    </div>`;
  previous.disabled = currentIndex === 0;
  next.disabled = currentIndex === filteredStudents.length - 1;
  document.getElementById('callNote').addEventListener('input', event => {
    localNotes[student.student_id] = event.target.value;
    writeStorage();
    const badge = document.getElementById('saveBadge');
    if (badge) badge.textContent = 'Đang lưu…';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      const note = event.target.value;
      try {
        const requestNote = () => workerRequest('/api/notes', {
          sessionToken: currentSessionToken,
          studentId: student.student_id,
          note
        });
        noteSaveQueue = noteSaveQueue.catch(() => {}).then(requestNote);
        await noteSaveQueue;
        removePendingNote(student.student_id);
        if (badge) badge.textContent = '✓ Đã lưu lên Sheet';
        setStatus('');
      } catch (error) {
        const savedLocally = savePendingNote(student, note);
        if (badge) badge.textContent = savedLocally ? 'Đã lưu tạm trên thiết bị' : 'Không lưu được bản tạm';
        setStatus(savedLocally
          ? `Ghi chú chưa lên Sheet (${error.message}); đã lưu tạm trên thiết bị. Tải CSV ở phía trên để giữ bản sao.`
          : `Không tải lên Sheet và không lưu được hàng đợi tạm trên thiết bị (${error.message}). Hãy sao chép ghi chú khỏi ô để tránh mất dữ liệu.`, true);
      }
    }, 250);
  });
  document.getElementById('callLink').addEventListener('click', () => {
    localCalled[student.student_id] = true;
    writeStorage();
  });
  document.getElementById('toggleCalled').addEventListener('click', () => {
    localCalled[student.student_id] = !localCalled[student.student_id];
    writeStorage();
    renderCurrent();
  });
}

const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

function canMove(offset) {
  const nextIndex = currentIndex + offset;
  return nextIndex >= 0 && nextIndex < filteredStudents.length;
}

function move(offset, animate = true) {
  if (!canMove(offset)) return;
  currentIndex += offset;
  renderCurrent(animate && !reducedMotionQuery.matches ? offset : 0);
}

function logout() {
  try { localStorage.removeItem(rememberedSessionKey); } catch {}
  currentUser = null;
  currentSessionToken = '';
  captchaTicket = '';
  users = [];
  allStudents = [];
  filteredStudents = [];
  document.getElementById('appNav').hidden = true;
  document.getElementById('accountHeader').hidden = true;
  document.getElementById('callPage').hidden = true;
  document.getElementById('callHeader').hidden = true;
  document.getElementById('homePage').hidden = true;
  document.getElementById('viewer').hidden = true;
  document.getElementById('userAdminPanel').hidden = true;
  document.getElementById('loginPanel').hidden = false;
  document.getElementById('password').value = '';
  if (window.grecaptcha && recaptchaWidgetId !== null) grecaptcha.reset(recaptchaWidgetId);
  onCaptchaExpired();
}

function loadExternalScript(source, onLoad, onError) {
  const script = document.createElement('script');
  script.src = source;
  script.async = true;
  script.defer = true;
  script.onload = onLoad;
  script.onerror = onError;
  document.head.appendChild(script);
}

document.getElementById('logoutButton').addEventListener('click', logout);
document.getElementById('filterToggle').addEventListener('click', () => {
  const filterBar = document.getElementById('filterBar');
  const toggle = document.getElementById('filterToggle');
  filterBar.hidden = !filterBar.hidden;
  toggle.setAttribute('aria-expanded', String(!filterBar.hidden));
  toggle.setAttribute('aria-label', filterBar.hidden ? 'Hiện bộ lọc' : 'Ẩn bộ lọc');
});
document.addEventListener('click', event => {
  if (!(event.target instanceof Element)) return;
  if (event.target.closest('#downloadPendingNotes')) downloadPendingNotesCsv();
  if (event.target.closest('#retryPendingNotes')) retryPendingNotes();
});
document.getElementById('swipeGuide').addEventListener('click', event => {
  event.stopPropagation();
  event.currentTarget.hidden = true;
});
document.getElementById('swipeGuide').addEventListener('keydown', event => {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    event.currentTarget.hidden = true;
  }
});
document.querySelectorAll('[data-page]').forEach(button => button.addEventListener('click', () => showPage(button.dataset.page)));
document.querySelectorAll('[data-open-page]').forEach(button => button.addEventListener('click', () => showPage(button.dataset.openPage)));
document.getElementById('copyAccessJson').addEventListener('click', copyAccessJson);
document.getElementById('loginForm').addEventListener('submit', handlePasswordLogin);
document.querySelectorAll('[data-filter]').forEach(button => button.addEventListener('click', () => setMode(button.dataset.filter)));
document.getElementById('search').addEventListener('input', applyFilters);
document.getElementById('prevBtn').addEventListener('click', () => move(-1));
document.getElementById('nextBtn').addEventListener('click', () => move(1));
// Swipe on mobile: the card follows the finger, then either flies out
// (and the next card slides in from the other side) or springs back.
const callPage = document.getElementById('callPage');
const swipeCard = document.getElementById('card');
const SWIPE_SNAP_BACK = 'transform .24s cubic-bezier(.22, .8, .24, 1), opacity .24s ease';
const SWIPE_FLY_OUT_MS = 170;
let swipe = null;
let swipeAnimating = false;

function setCardDrag(x, transition = '', opacity = null) {
  swipeCard.style.transition = transition;
  swipeCard.style.transform = x ? `translate3d(${x}px, 0, 0)` : '';
  const width = swipeCard.offsetWidth || 1;
  swipeCard.style.opacity = opacity !== null ? String(opacity) : x ? String(Math.max(.55, 1 - Math.abs(x) / (width * 1.4))) : '';
}

callPage.addEventListener('touchstart', event => {
  swipe = null;
  if (swipeAnimating || !window.matchMedia('(max-width: 560px)').matches || event.touches.length !== 1) return;
  const target = event.target instanceof Element ? event.target : null;
  if (!target?.closest('.card') || target.closest('a, button, input, select') || !filteredStudents.length) return;
  const touch = event.touches[0];
  swipe = { x: touch.clientX, y: touch.clientY, dx: 0, axis: '', lastX: touch.clientX, lastTime: event.timeStamp, velocity: 0, hasTarget: false };
}, { passive: true });

callPage.addEventListener('touchmove', event => {
  if (!swipe || event.touches.length !== 1) return;
  const touch = event.touches[0];
  const deltaX = touch.clientX - swipe.x;
  const deltaY = touch.clientY - swipe.y;
  if (!swipe.axis) {
    if (Math.abs(deltaX) < 8 && Math.abs(deltaY) < 8) return;
    swipe.axis = Math.abs(deltaX) > Math.abs(deltaY) * 1.15 ? 'x' : 'y';
    if (swipe.axis === 'y') { swipe = null; return; }
    // Measure from where the drag was recognised so the card does not jump.
    swipe.x = touch.clientX - Math.sign(deltaX);
  }
  if (event.cancelable) event.preventDefault();
  const elapsed = event.timeStamp - swipe.lastTime;
  if (elapsed > 0) swipe.velocity = .7 * ((touch.clientX - swipe.lastX) / elapsed) + .3 * swipe.velocity;
  swipe.lastX = touch.clientX;
  swipe.lastTime = event.timeStamp;
  const rawX = touch.clientX - swipe.x;
  swipe.hasTarget = canMove(rawX < 0 ? 1 : -1);
  // Rubber-band resistance at the first/last record.
  swipe.dx = swipe.hasTarget ? rawX : Math.sign(rawX) * Math.pow(Math.abs(rawX), .7);
  setCardDrag(swipe.dx);
}, { passive: false });

function endSwipe() {
  if (!swipe) return;
  const current = swipe;
  swipe = null;
  if (current.axis !== 'x') return;
  const width = swipeCard.offsetWidth || 1;
  const offset = current.dx < 0 ? 1 : -1;
  const isFlick = Math.abs(current.velocity) > .45 && Math.sign(current.velocity) === Math.sign(current.dx) && Math.abs(current.dx) > 20;
  if (!current.hasTarget || (Math.abs(current.dx) < width * .28 && !isFlick)) {
    setCardDrag(0, SWIPE_SNAP_BACK);
    return;
  }
  if (reducedMotionQuery.matches) {
    move(offset, false);
    return;
  }
  swipeAnimating = true;
  setCardDrag(-offset * width * 1.05, `transform ${SWIPE_FLY_OUT_MS}ms cubic-bezier(.4, 0, 1, 1), opacity ${SWIPE_FLY_OUT_MS}ms ease-in`, 0);
  setTimeout(() => {
    swipeAnimating = false;
    move(offset);
  }, SWIPE_FLY_OUT_MS);
}

swipeCard.addEventListener('animationend', () => swipeCard.classList.remove('swipe-in-from-right', 'swipe-in-from-left'));
callPage.addEventListener('touchend', endSwipe, { passive: true });
callPage.addEventListener('touchcancel', () => {
  if (swipe?.axis === 'x') setCardDrag(0, SWIPE_SNAP_BACK);
  swipe = null;
}, { passive: true });
restoreRememberedSession();
document.addEventListener('keydown', event => {
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
  if (!document.getElementById('swipeGuide').hidden) return;
  if (event.key === 'ArrowLeft') move(-1);
  if (event.key === 'ArrowRight') move(1);
});

function renderRecaptchaWidget() {
  try {
    if (!window.grecaptcha || typeof grecaptcha.render !== 'function') {
      throw new Error('Google reCAPTCHA chưa sẵn sàng.');
    }
    recaptchaWidgetId = grecaptcha.render('captchaWidget', {
      sitekey: CONFIG.recaptchaSiteKey,
      callback: onCaptchaSolved,
      'expired-callback': onCaptchaExpired,
      'error-callback': () => showLoginError('Không xác minh được CAPTCHA. Thử lại.')
    });
  } catch (error) {
    console.error('Không thể hiển thị reCAPTCHA:', error);
    showLoginError('Không hiển thị được reCAPTCHA. Kiểm tra site key và domain trong Google Cloud.');
  }
}

if (CONFIG.recaptchaSiteKey) {
  window.onRecaptchaApiLoaded = renderRecaptchaWidget;
  loadExternalScript(
    'https://www.google.com/recaptcha/api.js?onload=onRecaptchaApiLoaded&render=explicit&hl=vi',
    null,
    () => showLoginError('Không tải được CAPTCHA. Kiểm tra kết nối mạng rồi thử lại.')
  );
} else {
  showLoginError('Điền reCAPTCHA site key vào CONFIG trong app.js.');
}
