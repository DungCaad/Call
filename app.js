// Chỉ gồm giá trị công khai; không đặt secret Google hoặc CAPTCHA ở đây.
const CONFIG = {
  googleClientId: '170091411499-va2nbnjltiq4d6rlirdhga5ehek168rp.apps.googleusercontent.com',
  workerUrl: 'https://call-backend.0116476089dung.workers.dev',
  recaptchaSiteKey: '6LfEzj4uAAAAAPfWSZ83mZh6H1O40f3OPqG4tDVB'
};

let currentUser = null;
let currentCredential = '';
let captchaTicket = '';
let recaptchaWidgetId = null;
let googleIdentityReady = false;
let googleInitialized = false;
let googleButtonRendered = false;
let users = [];
let allStudents = [];
let filteredStudents = [];
let localCalled = {};
let localNotes = {};
let currentIndex = 0;
let filterMode = 'all';
let saveTimer;

const userStorageKey = (type, userId) => `call_${type}_v3_${encodeURIComponent(userId)}`;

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
  account_not_enabled: 'Gmail này chưa có trong danh sách user hoặc đã bị tắt. Hãy liên hệ admin.',
  admin_required: 'Chỉ admin mới được quản lý user.',
  captcha_expired: 'Phiên CAPTCHA đã hết hạn. Hãy tải lại trang và xác nhận CAPTCHA lại.',
  captcha_failed: 'CAPTCHA chưa hợp lệ. Hãy xác nhận lại.',
  google_login_expired: 'Phiên đăng nhập Google đã hết hạn. Hãy đăng xuất rồi đăng nhập lại.',
  user_directory_not_initialized: 'Admin cần khởi tạo users.csv trong Cloudflare KV trước khi đăng nhập.',
  user_id_already_assigned: 'Mã user này đã được cấp cho tài khoản khác.',
  at_least_one_active_admin_required: 'Phải giữ lại ít nhất một admin đang hoạt động.',
  invalid_user: 'Email, mã user hoặc vai trò chưa hợp lệ.',
  sheet_missing_access_column: 'Sheet sinh viên cần có cột “Quyền truy cập” với giá trị là mảng JSON user_id.'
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
    throw new Error(message);
  }
  return result;
}

function initializeGoogleButton() {
  if (!captchaTicket || !googleIdentityReady || googleButtonRendered) return;
  if (!CONFIG.googleClientId || CONFIG.googleClientId.startsWith('YOUR_')) {
    showLoginError('Điền Google OAuth Client ID vào CONFIG trong app.js.');
    return;
  }
  if (!googleInitialized) {
    google.accounts.id.initialize({
      client_id: CONFIG.googleClientId,
      callback: handleGoogleCredential,
      auto_select: false,
      cancel_on_tap_outside: true
    });
    googleInitialized = true;
  }
  const buttonHost = document.getElementById('googleLoginButton');
  buttonHost.hidden = false;
  google.accounts.id.renderButton(buttonHost, { theme: 'outline', size: 'large', shape: 'rectangular', text: 'signin_with', width: 300 });
  googleButtonRendered = true;
}

async function onCaptchaSolved(token) {
  captchaTicket = '';
  googleButtonRendered = false;
  document.getElementById('googleLoginButton').hidden = true;
  showLoginError('Đang xác minh CAPTCHA...');
  try {
    const result = await workerRequest('/verify-captcha', { token });
    if (!result.success || !result.captchaTicket) throw new Error('Worker không xác nhận được CAPTCHA.');
    captchaTicket = result.captchaTicket;
    document.getElementById('loginError').textContent = 'Đã xác minh CAPTCHA. Tiếp tục bằng Google.';
    initializeGoogleButton();
  } catch (error) {
    showLoginError(error.message);
    if (window.grecaptcha && recaptchaWidgetId !== null) grecaptcha.reset(recaptchaWidgetId);
  }
}

function onCaptchaExpired() {
  captchaTicket = '';
  googleButtonRendered = false;
  document.getElementById('googleLoginButton').hidden = true;
  document.getElementById('googleLoginButton').replaceChildren();
  showLoginError('CAPTCHA hết hạn. Vui lòng xác nhận lại.');
}

async function handleGoogleCredential(response) {
  if (!response.credential) {
    showLoginError('Đăng nhập Google không thành công. Hãy thử lại.');
    return;
  }
  currentCredential = response.credential;
  try {
    showLoginError('Đang xác thực tài khoản và kiểm tra quyền...');
    const result = await workerRequest('/api/students', {
      credential: currentCredential,
      captchaTicket
    });
    currentUser = result.user;
    allStudents = Array.isArray(result.students) ? result.students : [];
    users = Array.isArray(result.users) ? result.users : [];
    localCalled = readStorage(userStorageKey('called', currentUser.user_id));
    localNotes = readStorage(userStorageKey('notes', currentUser.user_id));
    for (const student of allStudents) {
      if (localCalled[student.student_id] === undefined && student.called) localCalled[student.student_id] = true;
    }
    writeStorage();
    document.getElementById('accountLabel').textContent = `${currentUser.email} · ${currentUser.user_id} · ${currentUser.role}`;
    document.getElementById('manageUsersButton').hidden = currentUser.role !== 'admin';
    document.getElementById('loginPanel').hidden = true;
    document.getElementById('appHeader').hidden = false;
    document.getElementById('viewer').hidden = false;
    document.getElementById('loginError').textContent = '';
    setStatus('');
    applyFilters();
  } catch (error) {
    currentCredential = '';
    showLoginError(error.message);
  }
}

function updateUserTable() {
  const body = document.getElementById('userTableBody');
  body.innerHTML = users.map(user => `
    <tr>
      <td>${escapeHtml(user.email)}</td>
      <td>${escapeHtml(user.user_id)}</td>
      <td>${user.role === 'admin' ? 'Admin' : 'User'}</td>
      <td>${user.active ? 'Hoạt động' : 'Đã tắt'}</td>
      <td><button type="button" data-edit-email="${escapeHtml(user.email)}">Sửa</button></td>
    </tr>`).join('');
  body.querySelectorAll('[data-edit-email]').forEach(button => button.addEventListener('click', () => {
    const user = users.find(item => item.email === button.dataset.editEmail);
    if (!user) return;
    document.getElementById('userEmail').value = user.email;
    document.getElementById('userId').value = user.user_id;
    document.getElementById('userRole').value = user.role;
    document.getElementById('userActive').checked = user.active;
    document.getElementById('adminError').textContent = `Đang sửa ${user.email}.`;
  }));
}

function setAdminNotice(message, isError = false) {
  const element = document.getElementById('adminError');
  element.textContent = message;
  element.style.color = isError ? '#b3261e' : '#188038';
}

async function saveUser(event) {
  event.preventDefault();
  if (!currentUser || currentUser.role !== 'admin') return;
  const user = {
    email: document.getElementById('userEmail').value,
    user_id: document.getElementById('userId').value,
    role: document.getElementById('userRole').value,
    active: document.getElementById('userActive').checked
  };
  const submit = document.querySelector('#userForm button[type="submit"]');
  submit.disabled = true;
  setAdminNotice('Đang lưu user...');
  try {
    const result = await workerRequest('/api/users', { credential: currentCredential, captchaTicket, user });
    users = result.users || [];
    updateUserTable();
    document.getElementById('userForm').reset();
    document.getElementById('userActive').checked = true;
    setAdminNotice('Đã cập nhật danh sách user. Thay đổi quyền có thể mất tối đa khoảng một phút mới lan đến mọi khu vực.');
    const signedInUser = users.find(item => item.email === currentUser.email);
    if (!signedInUser || !signedInUser.active || signedInUser.role !== 'admin' || signedInUser.user_id !== currentUser.user_id) {
      logout();
      showLoginError('Tài khoản hiện tại vừa bị đổi quyền. Hãy đăng nhập lại.');
    }
  } catch (error) {
    setAdminNotice(error.message, true);
  } finally {
    submit.disabled = false;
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

function renderCurrent() {
  const card = document.getElementById('card');
  const previous = document.getElementById('prevBtn');
  const next = document.getElementById('nextBtn');
  if (!filteredStudents.length) {
    document.getElementById('counter').textContent = 'Không có sinh viên nào được cấp quyền trong mục này';
    card.className = 'card';
    card.innerHTML = '<div style="margin:auto;color:#777">Danh sách trống</div>';
    previous.disabled = next.disabled = true;
    return;
  }
  const student = filteredStudents[currentIndex];
  const isCalled = Boolean(localCalled[student.student_id]);
  document.getElementById('counter').textContent = `Sinh viên ${currentIndex + 1} / ${filteredStudents.length}`;
  card.className = isCalled ? 'card called' : 'card';
  card.innerHTML = `
    <div>
      <div class="msv">MSV: ${escapeHtml(student.student_id)}</div>
      <div class="name">${escapeHtml(student.full_name)}</div>
      <div class="phone">📞 ${escapeHtml(student.phone)}</div>
      <div class="note-box">Cần nhắc: ${escapeHtml(student.reminder)}</div>
      ${student.source_note ? `<div class="extra-note">${escapeHtml(student.source_note)}</div>` : ''}
      <div class="edit-note-group">
        <div class="edit-note-label"><span>Ghi chú cuộc gọi:</span><span class="save-badge" id="saveBadge">✓ Đã lưu</span></div>
        <textarea class="note-input" id="callNote" placeholder="Nhập ghi chú...">${escapeHtml(localNotes[student.student_id] ?? student.source_note)}</textarea>
      </div>
    </div>
    <div class="actions">
      <a href="tel:${encodeURIComponent(student.phone)}" class="btn-call" id="callLink">Gọi ngay</a>
      <button class="btn-check" id="toggleCalled" type="button">${isCalled ? '✓ Đã gọi (Bấm để bỏ đánh dấu)' : 'Đánh dấu đã gọi'}</button>
    </div>`;
  previous.disabled = currentIndex === 0;
  next.disabled = currentIndex === filteredStudents.length - 1;
  document.getElementById('callNote').addEventListener('input', event => {
    localNotes[student.student_id] = event.target.value;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      writeStorage();
      const badge = document.getElementById('saveBadge');
      if (badge) { badge.style.opacity = '1'; setTimeout(() => { badge.style.opacity = '0'; }, 1200); }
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

function move(offset) {
  const nextIndex = currentIndex + offset;
  if (nextIndex >= 0 && nextIndex < filteredStudents.length) {
    currentIndex = nextIndex;
    renderCurrent();
  }
}

function logout() {
  currentUser = null;
  currentCredential = '';
  captchaTicket = '';
  users = [];
  allStudents = [];
  filteredStudents = [];
  googleButtonRendered = false;
  document.getElementById('appHeader').hidden = true;
  document.getElementById('viewer').hidden = true;
  document.getElementById('userAdminPanel').hidden = true;
  document.getElementById('loginPanel').hidden = false;
  document.getElementById('googleLoginButton').hidden = true;
  document.getElementById('googleLoginButton').replaceChildren();
  document.getElementById('manageUsersButton').hidden = true;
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
document.getElementById('manageUsersButton').addEventListener('click', () => {
  const panel = document.getElementById('userAdminPanel');
  panel.hidden = !panel.hidden;
  if (!panel.hidden) updateUserTable();
});
document.getElementById('closeUserAdmin').addEventListener('click', () => {
  document.getElementById('userAdminPanel').hidden = true;
});
document.getElementById('userForm').addEventListener('submit', saveUser);
document.querySelectorAll('[data-filter]').forEach(button => button.addEventListener('click', () => setMode(button.dataset.filter)));
document.getElementById('search').addEventListener('input', applyFilters);
document.getElementById('prevBtn').addEventListener('click', () => move(-1));
document.getElementById('nextBtn').addEventListener('click', () => move(1));
document.addEventListener('keydown', event => {
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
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

loadExternalScript('https://accounts.google.com/gsi/client', () => {
  googleIdentityReady = true;
  initializeGoogleButton();
}, () => showLoginError('Không tải được Google Sign-In. Kiểm tra kết nối mạng rồi thử lại.'));
