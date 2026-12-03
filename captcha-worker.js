const corsHeaders = (origin) => ({
  "Access-Control-Allow-Origin": origin,
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
  "Vary": "Origin"
});

const json = (body, status, origin) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders(origin), "Content-Type": "application/json; charset=utf-8" }
});

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    if (!env.ALLOWED_ORIGIN || origin !== env.ALLOWED_ORIGIN) {
      return new Response("Origin not allowed", { status: 403 });
    }
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }
    if (request.method !== "POST") {
      return json({ success: false }, 405, origin);
    }
    if (!env.RECAPTCHA_SECRET) {
      return json({ success: false, error: "captcha_not_configured" }, 503, origin);
    }

    let payload;
    try {
      payload = await request.json();
    } catch {
      return json({ success: false }, 400, origin);
    }
    const token = typeof payload.token === "string" ? payload.token : "";
    if (!token || token.length > 4096) {
      return json({ success: false }, 400, origin);
    }

    const verification = new URLSearchParams({ secret: env.RECAPTCHA_SECRET, response: token });
    const remoteIp = request.headers.get("CF-Connecting-IP");
    if (remoteIp) verification.set("remoteip", remoteIp);
    try {
      const response = await fetch("https://www.google.com/recaptcha/api/siteverify", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: verification
      });
      if (!response.ok) return json({ success: false }, 502, origin);
      const result = await response.json();
      const valid = result.success === true && result.hostname === env.ALLOWED_HOSTNAME;
      return json({ success: valid }, valid ? 200 : 400, origin);
    } catch {
      return json({ success: false }, 502, origin);
    }
  }
};
