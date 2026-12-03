const STUDENT_SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";
const GOOGLE_CERTS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_SHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets/";
const USERS_KEY = "users.csv";

let cachedGoogleKeys = null;
let googleKeysExpireAt = 0;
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
  const payload = bytesToBase64Url(new TextEncoder().encode(JSON.stringify({ exp: now + 28800, iat: now })));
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

async function getGoogleKeys() {
  if (cachedGoogleKeys && googleKeysExpireAt > Date.now()) return cachedGoogleKeys;
  const response = await fetch(GOOGLE_CERTS_URL);
  if (!response.ok) throw new Error("Google signing keys unavailable");
  const body = await response.json();
  const maxAge = Number((response.headers.get("Cache-Control") || "").match(/max-age=(\d+)/)?.[1] || 300);
  cachedGoogleKeys = body.keys || [];
  googleKeysExpireAt = Date.now() + maxAge * 1000;
  return cachedGoogleKeys;
}

async function verifyGoogleCredential(idToken, env) {
  const parts = typeof idToken === "string" ? idToken.split(".") : [];
  if (parts.length !== 3) throw new Error("Google sign-in token is invalid");
  const header = decodeJsonSegment(parts[0]);
  const claims = decodeJsonSegment(parts[1]);
  if (header.alg !== "RS256" || !header.kid) throw new Error("Google token algorithm is invalid");
  const keys = await getGoogleKeys();
  const jwk = keys.find(key => key.kid === header.kid && key.kty === "RSA");
  if (!jwk) throw new Error("Google signing key not found");
  const key = await crypto.subtle.importKey(
    "jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]
  );
  const verified = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5", key, decodeBase64Url(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
  );
  const now = Math.floor(Date.now() / 1000);
  const issuerOk = ["accounts.google.com", "https://accounts.google.com"].includes(claims.iss);
  const audienceOk = claims.aud === env.GOOGLE_CLIENT_ID || (Array.isArray(claims.aud) && claims.aud.includes(env.GOOGLE_CLIENT_ID));
  if (!verified || !issuerOk || !audienceOk || claims.exp <= now || claims.iat > now + 60 || claims.email_verified !== true || !claims.email) {
    throw new Error("Google identity could not be verified");
  }
  return {
    email: String(claims.email).trim().toLowerCase(),
    name: String(claims.name || ""),
    subject: String(claims.sub || "")
  };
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

function parseCsv(text) {
  const rows = [];
  let row = [];
  let value = "";
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (character === '"' && quoted && text[index + 1] === '"') {
      value += '"';
      index++;
    } else if (character === '"') {
      quoted = !quoted;
    } else if (character === "," && !quoted) {
      row.push(value);
      value = "";
    } else if ((character === "\n" || character === "\r") && !quoted) {
      if (character === "\r" && text[index + 1] === "\n") index++;
      row.push(value);
      if (row.some(cell => cell !== "")) rows.push(row);
      row = [];
      value = "";
    } else {
      value += character;
    }
  }
  if (value || row.length) {
    row.push(value);
    if (row.some(cell => cell !== "")) rows.push(row);
  }
  return rows;
}

function csvCell(value) {
  const text = String(value ?? "");
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function serializeCsv(users) {
  const rows = [["email", "user_id", "role", "active"], ...users.map(user => [user.email, user.user_id, user.role, user.active ? "true" : "false"] )];
  return rows.map(row => row.map(csvCell).join(",")).join("\r\n");
}

function parseUsersCsv(csv) {
  const rows = parseCsv(csv || "");
  if (!rows.length) return [];
  const headers = rows[0].map(value => value.replace(/^\uFEFF/, "").trim().toLowerCase());
  const indexes = Object.fromEntries(headers.map((header, index) => [header, index]));
  if (["email", "user_id", "role"].some(name => indexes[name] === undefined)) throw new Error("users.csv needs email,user_id,role columns");
  return rows.slice(1).map(row => ({
    email: String(row[indexes.email] || "").trim().toLowerCase(),
    user_id: String(row[indexes.user_id] || "").trim(),
    role: String(row[indexes.role] || "").trim().toLowerCase(),
    active: indexes.active === undefined || !["false", "0", "no", "inactive"].includes(String(row[indexes.active] || "true").trim().toLowerCase())
  })).filter(user => user.email && user.user_id && ["admin", "user"].includes(user.role));
}

async function getUsers(env) {
  if (!env.USERS_KV) throw new Error("Bind a private Workers KV namespace as USERS_KV");
  const csv = await env.USERS_KV.get(USERS_KEY);
  if (csv === null) throw new Error("Initialize users.csv in the private Workers KV namespace");
  return parseUsersCsv(csv);
}

async function authenticateRequest(payload, env) {
  if (!(await isCaptchaTicketValid(payload.captchaTicket, env))) throw new Error("Captcha verification expired; try again");
  const identity = await verifyGoogleCredential(payload.credential, env);
  const users = await getUsers(env);
  const account = users.find(user => user.email === identity.email && user.active);
  if (!account) throw new Error("Google account is not enabled for this app");
  return { identity, account, users };
}

function headerIndexes(headerRow) {
  return Object.fromEntries(headerRow.map((value, index) => [String(value || "").trim(), index]));
}

function getCell(row, indexes, header) {
  const index = indexes[header];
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

async function getAuthorizedStudents(account, env) {
  const serviceToken = await getServiceAccountToken(env);
  const rows = await readSheetRows(env.STUDENTS_GID || "0", env, serviceToken);
  const indexes = headerIndexes(rows[0]);
  const required = [
    "Đã gọi", "Mã SV", "Họ và tên lót", "Tên", "Điện thoại di động",
    "Nội dung cần nhắc nhở", "Kiểm tra dữ liệu", "Ghi chú", "Quyền truy cập"
  ];
  const missing = required.filter(header => indexes[header] === undefined);
  if (missing.length) throw new Error(`Student sheet missing columns: ${missing.join(", ")}`);
  const adminsSeeAll = account.role === "admin";
  return rows.slice(1).filter(row => {
    const studentId = getCell(row, indexes, "Mã SV");
    const phone = getCell(row, indexes, "Điện thoại di động");
    if (!studentId || !phone) return false;
    return adminsSeeAll || parseAccessIds(getCell(row, indexes, "Quyền truy cập")).includes(account.user_id);
  }).map(row => {
    let phone = getCell(row, indexes, "Điện thoại di động").replace(/\D/g, "");
    if (phone && !phone.startsWith("0")) phone = `0${phone}`;
    return {
      student_id: getCell(row, indexes, "Mã SV"),
      full_name: [getCell(row, indexes, "Họ và tên lót"), getCell(row, indexes, "Tên")].filter(Boolean).join(" "),
      phone,
      reminder: getCell(row, indexes, "Nội dung cần nhắc nhở") || "Không có",
      source_note: [getCell(row, indexes, "Kiểm tra dữ liệu"), getCell(row, indexes, "Ghi chú")].filter(Boolean).join(" • "),
      called: getCell(row, indexes, "Đã gọi").toUpperCase() === "TRUE"
    };
  });
}

function publicUser(user) {
  return { email: user.email, user_id: user.user_id, role: user.role, active: user.active };
}

function validUserInput(input) {
  if (!input || typeof input !== "object") return null;
  const email = String(input.email || "").trim().toLowerCase();
  const user_id = String(input.user_id || "").trim();
  const role = String(input.role || "").trim().toLowerCase();
  const active = input.active !== false;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^[\w.-]{1,64}$/.test(user_id) || !["admin", "user"].includes(role)) return null;
  return { email, user_id, role, active };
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

    if (path.endsWith("/api/students")) {
      const { identity, account, users } = await authenticateRequest(payload, env);
      const students = await getAuthorizedStudents(account, env);
      return reply({
        user: { email: identity.email, user_id: account.user_id, role: account.role },
        students,
        users: account.role === "admin" ? users.map(publicUser) : []
      }, 200, origin);
    }

    if (path.endsWith("/api/users")) {
      const { account, users } = await authenticateRequest(payload, env);
      if (account.role !== "admin") return reply({ error: "admin_required" }, 403, origin);
      const nextUser = validUserInput(payload.user);
      if (!nextUser) return reply({ error: "invalid_user" }, 400, origin);
      const byEmail = users.findIndex(user => user.email === nextUser.email);
      const byId = users.findIndex(user => user.user_id === nextUser.user_id);
      if (byEmail >= 0 && byId >= 0 && byEmail !== byId) {
        return reply({ error: "user_id_already_assigned" }, 409, origin);
      }
      const existing = byEmail >= 0 ? byEmail : byId;
      if (existing >= 0) users[existing] = nextUser;
      else users.push(nextUser);
      if (!users.some(user => user.role === "admin" && user.active)) {
        return reply({ error: "at_least_one_active_admin_required" }, 400, origin);
      }
      await env.USERS_KV.put(USERS_KEY, serializeCsv(users));
      return reply({ users: users.map(publicUser) }, 200, origin);
    }

    return reply({ error: "not_found" }, 404, origin);
  } catch (error) {
    const message = String(error?.message || "request_failed");
    if (message.includes("not enabled")) return reply({ error: "account_not_enabled" }, 403, origin);
    if (message.includes("Captcha verification expired")) return reply({ error: "captcha_expired" }, 401, origin);
    if (message.includes("Google identity") || message.includes("Google token")) return reply({ error: "google_login_expired" }, 401, origin);
    if (message.includes("users.csv")) return reply({ error: "user_directory_not_initialized" }, 503, origin);
    if (message.includes("missing columns")) return reply({ error: "sheet_missing_access_column", detail: message }, 503, origin);
    return reply({ error: "request_failed", detail: message }, 502, origin);
  }
}

export default {
  async fetch(request, env) {
    return routeRequest(request, env);
  }
};
