const STUDENT_SCOPE = "https://www.googleapis.com/auth/spreadsheets";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_SHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets/";

let cachedServiceToken = "";
let serviceTokenExpireAt = 0;

function headersFor(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
}

function reply(body, status, origin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headersFor(origin), "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}

function bytesToBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decodeBase64Url(value) {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = atob(base64);
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

function decodeJsonSegment(segment) {
  return JSON.parse(new TextDecoder().decode(decodeBase64Url(segment)));
}

async function makeCaptchaTicket(env) {
  const now = Math.floor(Date.now() / 1000);
  const payload = bytesToBase64Url(new TextEncoder().encode(JSON.stringify({ exp: now + 300, iat: now })));
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(env.CAPTCHA_TICKET_SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return `${payload}.${bytesToBase64Url(new Uint8Array(signature))}`;
}

async function isCaptchaTicketValid(ticket, env) {
  if (!ticket || !env.CAPTCHA_TICKET_SECRET) return false;
  const [payloadPart, signaturePart, extra] = ticket.split(".");
  if (!payloadPart || !signaturePart || extra) return false;
  try {
    const key = await crypto.subtle.importKey(
      "raw", new TextEncoder().encode(env.CAPTCHA_TICKET_SECRET),
      { name: "HMAC", hash: "SHA-256" }, false, ["verify"]
    );
    const valid = await crypto.subtle.verify(
      "HMAC", key, decodeBase64Url(signaturePart), new TextEncoder().encode(payloadPart)
    );
    const payload = decodeJsonSegment(payloadPart);
    const now = Math.floor(Date.now() / 1000);
    return valid && payload.exp > now && payload.iat <= now + 30;
  } catch {
    return false;
  }
}

async function verifyRecaptcha(token, request, env) {
  const values = new URLSearchParams({ secret: env.RECAPTCHA_SECRET, response: token });
  const remoteIp = request.headers.get("CF-Connecting-IP");
  if (remoteIp) values.set("remoteip", remoteIp);
  const response = await fetch("https://www.google.com/recaptcha/api/siteverify", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: values
  });
  if (!response.ok) return false;
  const result = await response.json();
  return result.success === true && result.hostname === env.ALLOWED_HOSTNAME;
}

function pemToBytes(privateKey) {
  const contents = privateKey.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  const binary = atob(contents);
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

async function getServiceAccountToken(env) {
  if (cachedServiceToken && serviceTokenExpireAt > Date.now() + 60000) return cachedServiceToken;
  if (!env.GOOGLE_SERVICE_ACCOUNT_JSON) throw new Error("Google service account is not configured");
  const serviceAccount = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  const now = Math.floor(Date.now() / 1000);
  const jwtHeader = bytesToBase64Url(new TextEncoder().encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const jwtClaims = bytesToBase64Url(new TextEncoder().encode(JSON.stringify({
    iss: serviceAccount.client_email,
    scope: STUDENT_SCOPE,
    aud: GOOGLE_TOKEN_URL,
    iat: now,
    exp: now + 3600
  })));
  const unsigned = `${jwtHeader}.${jwtClaims}`;
  const privateKey = await crypto.subtle.importKey(
    "pkcs8", pemToBytes(serviceAccount.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]
  );
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(unsigned));
  const assertion = `${unsigned}.${bytesToBase64Url(new Uint8Array(signature))}`;
  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion
    })
  });
  if (!response.ok) throw new Error("Google service account could not access Sheets");
  const result = await response.json();
  cachedServiceToken = result.access_token;
  serviceTokenExpireAt = Date.now() + Number(result.expires_in || 3600) * 1000;
  return cachedServiceToken;
}

async function sheetsGet(url, accessToken) {
  const response = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!response.ok) throw new Error(`Google Sheets API returned ${response.status}`);
  return response.json();
}

async function sheetsPut(url, accessToken, body) {
  const response = await fetch(url, {
    method: "PUT",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!response.ok) throw new Error(`Google Sheets API returned ${response.status}`);
  return response.json();
}

async function readSheetRows(gid, env, accessToken) {
  const metadata = await sheetsGet(
    `${GOOGLE_SHEETS_API}${encodeURIComponent(env.GOOGLE_SHEET_ID)}?fields=sheets.properties(sheetId,title)`, accessToken
  );
  const sheet = (metadata.sheets || []).map(item => item.properties).find(item => item.sheetId === Number(gid));
  if (!sheet) throw new Error(`Sheet tab gid=${gid} was not found`);
  const range = `'${sheet.title.replace(/'/g, "''")}'!A:Z`;
  const result = await sheetsGet(
    `${GOOGLE_SHEETS_API}${encodeURIComponent(env.GOOGLE_SHEET_ID)}/values/${encodeURIComponent(range)}`, accessToken
  );
  if (!Array.isArray(result.values) || !result.values.length) throw new Error("Sheet tab is empty");
  return result.values;
}

async function readSheetRowsByTitle(title, env, accessToken) {
  const metadata = await sheetsGet(
    `${GOOGLE_SHEETS_API}${encodeURIComponent(env.GOOGLE_SHEET_ID)}?fields=sheets.properties(sheetId,title)`, accessToken
  );
  const sheet = (metadata.sheets || []).map(item => item.properties).find(item => item.title === title);
  if (!sheet) throw new Error(`Account sheet "${title}" was not found`);
  const range = `'${sheet.title.replace(/'/g, "''")}'!A:Z`;
  const result = await sheetsGet(
    `${GOOGLE_SHEETS_API}${encodeURIComponent(env.GOOGLE_SHEET_ID)}/values/${encodeURIComponent(range)}`, accessToken
  );
  if (!Array.isArray(result.values) || !result.values.length) throw new Error(`Account sheet "${title}" is empty`);
  return result.values;
}

function headerIndexes(headerRow) {
  return Object.fromEntries(headerRow.map((value, index) => [String(value || "").trim().toLowerCase(), index]));
}

function getCell(row, indexes, header) {
  const index = indexes[String(header).trim().toLowerCase()];
  return index === undefined || index >= row.length ? "" : String(row[index] ?? "").trim();
}

function parseAccessIds(raw) {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value.map(item => String(item).trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

async function getAccounts(env, serviceToken) {
  const rows = await readSheetRowsByTitle(env.USERS_TAB_NAME || "TaiKhoan", env, serviceToken);
  const indexes = headerIndexes(rows[0]);
  const required = ["username", "user_id", "role", "active"];
  const missing = required.filter(name => indexes[name] === undefined);
  if (indexes.password === undefined && indexes.password_hash === undefined) missing.push("password");
  if (missing.length) throw new Error(`Account sheet missing columns: ${missing.join(", ")}`);
  return rows.slice(1).map(row => ({
    username: getCell(row, indexes, "username").toLowerCase(),
    password: getCell(row, indexes, indexes.password === undefined ? "password_hash" : "password"),
    user_id: getCell(row, indexes, "user_id"),
    role: getCell(row, indexes, "role").toLowerCase(),
    active: ["true", "1", "yes", "active"].includes(getCell(row, indexes, "active").toLowerCase())
  })).filter(account => account.username && account.user_id && ["admin", "user"].includes(account.role));
}

async function verifyPassword(password, storedPassword) {
  const value = String(storedPassword || "");
  if (!value.startsWith("pbkdf2_sha256$")) return value.length > 0 && password === value;
  const encodedHash = value;
  const [algorithm, iterationText, saltText, digestText, extra] = String(encodedHash || "").split("$");
  const iterations = Number(iterationText);
  if (algorithm !== "pbkdf2_sha256" || !Number.isInteger(iterations) || iterations < 100000 || iterations > 500000 || !saltText || !digestText || extra !== undefined) return false;
  try {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
    const digest = new Uint8Array(await crypto.subtle.deriveBits(
      { name: "PBKDF2", salt: decodeBase64Url(saltText), iterations, hash: "SHA-256" }, key, 256
    ));
    const expected = decodeBase64Url(digestText);
    if (digest.length !== expected.length) return false;
    let difference = 0;
    for (let index = 0; index < digest.length; index++) difference |= digest[index] ^ expected[index];
    return difference === 0;
  } catch {
    return false;
  }
}

async function passwordSessionTag(password, env) {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(env.CAPTCHA_TICKET_SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(String(password || "")));
  return bytesToBase64Url(new Uint8Array(signature));
}

async function makeSessionToken(account, env, rememberMe = false) {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    type: "session", username: account.username, user_id: account.user_id, role: account.role,
    iat: now
  };
  if (rememberMe) {
    claims.rememberMe = true;
    claims.passwordTag = await passwordSessionTag(account.password, env);
  } else {
    claims.exp = now + 8 * 60 * 60;
  }
  const payload = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(claims)));
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(env.CAPTCHA_TICKET_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return `${payload}.${bytesToBase64Url(new Uint8Array(signature))}`;
}

async function authenticateRequest(payload, env) {
  if (!payload.sessionToken || !env.CAPTCHA_TICKET_SECRET) throw new Error("Login session expired");
  const [payloadPart, signaturePart, extra] = String(payload.sessionToken).split(".");
  if (!payloadPart || !signaturePart || extra) throw new Error("Login session expired");
  let session;
  try {
    const key = await crypto.subtle.importKey(
      "raw", new TextEncoder().encode(env.CAPTCHA_TICKET_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]
    );
    const valid = await crypto.subtle.verify(
      "HMAC", key, decodeBase64Url(signaturePart), new TextEncoder().encode(payloadPart)
    );
    session = decodeJsonSegment(payloadPart);
    const now = Math.floor(Date.now() / 1000);
    const expired = session.exp !== undefined && session.exp <= now;
    if (!valid || session.type !== "session" || expired || session.iat > now + 30) throw new Error("Login session expired");
  } catch {
    throw new Error("Login session expired");
  }
  const serviceToken = await getServiceAccountToken(env);
  const accounts = await getAccounts(env, serviceToken);
  const account = accounts.find(item => item.username === session.username && item.active);
  if (!account || account.user_id !== session.user_id || account.role !== session.role) throw new Error("Login session expired");
  if (session.rememberMe === true) {
    const currentPasswordTag = await passwordSessionTag(account.password, env);
    if (!session.passwordTag || session.passwordTag !== currentPasswordTag) throw new Error("Login session expired");
  }
  return { account, accounts, serviceToken };
}

function publicAccount(account) {
  return { username: account.username, user_id: account.user_id, role: account.role, active: account.active };
}

async function getAuthorizedStudents(account, env) {
  const serviceToken = await getServiceAccountToken(env);
  const rows = await readSheetRows(env.STUDENTS_GID || "0", env, serviceToken);
  const indexes = headerIndexes(rows[0]);
  const required = [
    "Đã gọi", "Mã SV", "Họ và tên lót", "Tên", "Điện thoại di động",
    "Nội dung cần nhắc nhở", "Kiểm tra dữ liệu", "Ghi chú"
  ];
  const missing = required.filter(header => indexes[header.toLowerCase()] === undefined);
  if (missing.length) throw new Error(`Student sheet missing columns: ${missing.join(", ")}`);
  const adminsSeeAll = account.role === "admin";
  return rows.slice(1).map((row, index) => ({ row, sheetRow: index + 2 })).filter(({ row }) => {
    const studentId = getCell(row, indexes, "Mã SV");
    const phone = getCell(row, indexes, "Điện thoại di động");
    if (!studentId || !phone) return false;
    return adminsSeeAll || parseAccessIds(getCell(row, indexes, "Quyền truy cập")).includes(account.user_id);
  }).map(({ row, sheetRow }) => {
    let phone = getCell(row, indexes, "Điện thoại di động").replace(/\D/g, "");
    if (phone && !phone.startsWith("0")) phone = `0${phone}`;
    const callLink = getCell(row, indexes, "link gọi");
    return {
      student_id: getCell(row, indexes, "Mã SV"),
      sheet_row: sheetRow,
      full_name: [getCell(row, indexes, "Họ và tên lót"), getCell(row, indexes, "Tên")].filter(Boolean).join(" "),
      phone,
      call_link: callLink,
      campus: getCell(row, indexes, "Cơ sở"),
      ccav: getCell(row, indexes, "CCAV"),
      ccth: getCell(row, indexes, "CCTH"),
      nckh: getCell(row, indexes, "NCKH"),
      required_content_count: getCell(row, indexes, "Số nội dung phải đạt"),
      missing_content_count: getCell(row, indexes, "Số nội dung còn thiếu"),
      reminder: getCell(row, indexes, "Nội dung cần nhắc nhở") || "Không có",
      data_check: getCell(row, indexes, "Kiểm tra dữ liệu"),
      source_note: getCell(row, indexes, "Ghi chú"),
      call_note: getCell(row, indexes, "Ghi chú cuộc gọi"),
      called: getCell(row, indexes, "Đã gọi").toUpperCase() === "TRUE"
    };
  });
}

async function saveCallNote(account, studentId, note, env) {
  const cleanedStudentId = String(studentId || "").trim();
  const cleanedNote = String(note ?? "");
  if (!cleanedStudentId || cleanedStudentId.length > 128 || cleanedNote.length > 5000) {
    throw new Error("Invalid call note");
  }

  const students = await getAuthorizedStudents(account, env);
  const student = students.find(item => item.student_id === cleanedStudentId);
  if (!student) throw new Error("Student is not accessible to this account");

  const serviceToken = await getServiceAccountToken(env);
  const rows = await readSheetRows(env.STUDENTS_GID || "0", env, serviceToken);
  const indexes = headerIndexes(rows[0]);
  const noteColumn = indexes["ghi chú cuộc gọi"];
  if (noteColumn === undefined) throw new Error("Student sheet missing call note column");

  const metadata = await sheetsGet(
    `${GOOGLE_SHEETS_API}${encodeURIComponent(env.GOOGLE_SHEET_ID)}?fields=sheets.properties(sheetId,title)`, serviceToken
  );
  const sheet = (metadata.sheets || []).map(item => item.properties).find(item => item.sheetId === Number(env.STUDENTS_GID || "0"));
  if (!sheet) throw new Error(`Sheet tab gid=${env.STUDENTS_GID || "0"} was not found`);
  let columnName = "";
  for (let value = noteColumn + 1; value > 0; value = Math.floor((value - 1) / 26)) {
    columnName = String.fromCharCode(65 + ((value - 1) % 26)) + columnName;
  }
  const range = `'${sheet.title.replace(/'/g, "''")}'!${columnName}${student.sheet_row}`;
  await sheetsPut(
    `${GOOGLE_SHEETS_API}${encodeURIComponent(env.GOOGLE_SHEET_ID)}/values/${encodeURIComponent(range)}?valueInputOption=RAW`,
    serviceToken,
    { range, majorDimension: "ROWS", values: [[cleanedNote]] }
  );
  return { saved: true };
}

async function routeRequest(request, env) {
  const origin = request.headers.get("Origin") || "";
  if (!env.ALLOWED_ORIGIN || origin !== env.ALLOWED_ORIGIN) return new Response("Origin not allowed", { status: 403 });
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: headersFor(origin) });
  if (request.method !== "POST") return reply({ error: "method_not_allowed" }, 405, origin);
  const path = new URL(request.url).pathname.replace(/\/+$/, "");

  let payload;
  try { payload = await request.json(); }
  catch { return reply({ error: "invalid_json" }, 400, origin); }

  try {
    if (path.endsWith("/verify-captcha")) {
      const token = typeof payload.token === "string" ? payload.token : "";
      if (!env.RECAPTCHA_SECRET || !env.CAPTCHA_TICKET_SECRET || !env.ALLOWED_HOSTNAME) {
        return reply({ error: "captcha_not_configured" }, 503, origin);
      }
      if (!token || token.length > 4096) return reply({ error: "captcha_token_required" }, 400, origin);
      if (!(await verifyRecaptcha(token, request, env))) return reply({ error: "captcha_failed" }, 400, origin);
      return reply({ success: true, captchaTicket: await makeCaptchaTicket(env) }, 200, origin);
    }

    if (path.endsWith("/api/login")) {
      if (!(await isCaptchaTicketValid(payload.captchaTicket, env))) throw new Error("Captcha verification expired; try again");
      const username = String(payload.username || "").trim().toLowerCase();
      const password = String(payload.password || "");
      if (!username || !password || username.length > 64 || password.length > 256) {
        return reply({ error: "invalid_credentials" }, 401, origin);
      }
      const serviceToken = await getServiceAccountToken(env);
      const accounts = await getAccounts(env, serviceToken);
      const account = accounts.find(item => item.username === username && item.active);
      if (!account || !(await verifyPassword(password, account.password))) {
        return reply({ error: "invalid_credentials" }, 401, origin);
      }
      return reply({
        sessionToken: await makeSessionToken(account, env, payload.rememberMe === true),
        user: publicAccount(account)
      }, 200, origin);
    }

    if (path.endsWith("/api/students")) {
      const { account, accounts } = await authenticateRequest(payload, env);
      const students = await getAuthorizedStudents(account, env);
      return reply({
        user: publicAccount(account),
        students,
        users: account.role === "admin" ? accounts.map(publicAccount) : []
      }, 200, origin);
    }

    if (path.endsWith("/api/notes")) {
      const { account } = await authenticateRequest(payload, env);
      const result = await saveCallNote(account, payload.studentId, payload.note, env);
      return reply(result, 200, origin);
    }

    return reply({ error: "not_found" }, 404, origin);
  } catch (error) {
    const message = String(error?.message || "request_failed");
    if (message.includes("not enabled")) return reply({ error: "account_not_enabled" }, 403, origin);
    if (message.includes("Captcha verification expired")) return reply({ error: "captcha_expired" }, 401, origin);
    if (message.includes("Login session expired")) return reply({ error: "login_session_expired" }, 401, origin);
    if (message.includes("Account sheet") || message.includes("Sheet tab \"TaiKhoan\"") || message.includes("Sheet tab 'TaiKhoan'")) {
      return reply({ error: "account_sheet_not_initialized", detail: message }, 503, origin);
    }
    if (message.includes("Sheet tab is empty")) return reply({ error: "student_sheet_empty" }, 503, origin);
    if (message.includes("missing call note column")) return reply({ error: "sheet_missing_call_note_column" }, 503, origin);
    if (message.includes("missing columns")) return reply({ error: "sheet_missing_access_column", detail: message }, 503, origin);
    if (message.includes("Student is not accessible")) return reply({ error: "student_not_accessible" }, 403, origin);
    if (message.includes("Invalid call note")) return reply({ error: "invalid_call_note" }, 400, origin);
    return reply({ error: "request_failed", detail: message }, 502, origin);
  }
}

export default {
  async fetch(request, env) {
    return routeRequest(request, env);
  }
};
