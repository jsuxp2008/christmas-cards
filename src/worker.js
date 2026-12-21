// 圣诞奇境·东方祝福 — Cloudflare Worker（验证码模式 C，v2 首页输码）
// 规则：管理员建卡 -> 首页链接+6位验证码（或专属链接+验证码）给买家A；
// A 在首页输验证码即可进入自己的贺卡（验证码全局唯一，KV 存 code 哈希索引），
// 也可打开专属链接输码；A 不限次送朋友；朋友免码打开、无转送入口、
// 服务端拒绝朋友链接转送。无名额、无设备绑定。
// 机密只来自环境变量/Secret：ADMIN_PASSWORD（必填）、CODE_PEPPER（可选）。

const GIFTS = ["sock","ginger","cocoa","scarf","gloves","ball","deer","hat","candy","lamp","musicbox","cake","flowers","movie","hongbao","star"];
const STYLES = ["movie","orient","cute"];
const TOKEN_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
const LOCK_AFTER = 5, LOCK_MS = 10 * 60 * 1000;

const enc = new TextEncoder();
function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}
async function sha256hex(s) {
  const buf = await crypto.subtle.digest("SHA-256", enc.encode(s));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
}
function timingSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
function randToken(len = 12) {
  const a = new Uint8Array(len); crypto.getRandomValues(a);
  return [...a].map(x => TOKEN_CHARS[x % TOKEN_CHARS.length]).join("");
}
function randCode() {
  const a = new Uint32Array(1); crypto.getRandomValues(a);
  return String(a[0] % 1000000).padStart(6, "0");
}
async function codeHash(env, token, code) {
  return sha256hex(token + ":" + code + ":" + (env.CODE_PEPPER || env.ADMIN_PASSWORD || ""));
}
// 首页输码索引：键 = 验证码的哈希（不存明文），值 = token。验证码全局唯一靠它保证。
async function codeIndexKey(env, code) {
  return "codeidx:" + await sha256hex("codeidx:" + code + ":" + (env.CODE_PEPPER || env.ADMIN_PASSWORD || ""));
}
async function newUniqueCode(env) {
  for (let i = 0; i < 20; i++) {
    const code = randCode();
    if (!(await env.CARDS.get(await codeIndexKey(env, code)))) return code;
  }
  throw new Error("code generation failed");
}
function cleanName(v) {
  if (typeof v !== "string") return null;
  const s = v.trim().slice(0, 20);
  return s ? s : null;
}
function validateCardInput(body, needFrom) {
  const to = cleanName(body.to);
  const from = needFrom ? cleanName(body.from) : null;
  const blessing = Number(body.blessing);
  const style = body.style;
  const giftMode = String(body.giftMode);
  const gifts = Array.isArray(body.gifts) ? body.gifts : [];
  if (!to || (needFrom && !from)) return null;
  if (!Number.isInteger(blessing) || blessing < 0 || blessing > 5) return null;
  if (!STYLES.includes(style)) return null;
  if (giftMode !== "1" && giftMode !== "3") return null;
  const need = giftMode === "1" ? 1 : 3;
  if (gifts.length < need || gifts.slice(0, need).some(g => !GIFTS.includes(g))) return null;
  return { to, from, blessing, style, giftMode, gifts: gifts.slice(0, 3) };
}
async function newUniqueToken(env) {
  for (let i = 0; i < 10; i++) {
    const t = randToken(12);
    if (!(await env.CARDS.get("card:" + t))) return t;
  }
  throw new Error("token generation failed");
}
async function getCard(env, token) {
  if (!token || typeof token !== "string" || token.length > 64) return null;
  const raw = await env.CARDS.get("card:" + token);
  return raw ? JSON.parse(raw) : null;
}
function publicCard(card) {
  return { to: card.to, from: card.from, blessing: card.blessing, style: card.style,
           giftMode: card.giftMode, gifts: card.gifts, layer: card.layer };
}
// --- 管理员会话：HMAC 签名 token（以 ADMIN_PASSWORD 为密钥派生）---
async function hmacHex(key, msg) {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, enc.encode(msg));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, "0")).join("");
}
async function makeSession(env) {
  const exp = Date.now() + 2 * 3600 * 1000;
  const sig = await hmacHex(env.ADMIN_PASSWORD, "admin:" + exp);
  return exp + "." + sig;
}
async function isAdmin(req, env) {
  if (!env.ADMIN_PASSWORD) return false;
  const auth = req.headers.get("authorization") || "";
  const m = auth.match(/^Bearer (\d+)\.([0-9a-f]{64})$/);
  if (!m) return false;
  if (Number(m[1]) < Date.now()) return false;
  const sig = await hmacHex(env.ADMIN_PASSWORD, "admin:" + m[1]);
  return timingSafeEqual(sig, m[2]);
}
// --- 验证码尝试锁定 ---
// 专属链接输码：按 token+IP 锁；首页输码查卡：按 IP 锁（防扫码猜卡）。
async function ipHash(req) {
  const ip = req.headers.get("cf-connecting-ip") || req.headers.get("x-forwarded-for") || "local";
  return (await sha256hex(ip)).slice(0, 16);
}
async function lockState(env, key) {
  const raw = await env.CARDS.get(key);
  const st = raw ? JSON.parse(raw) : { fails: 0, lockedUntil: 0 };
  return { raw, st, locked: st.lockedUntil > Date.now() };
}
async function recordFail(env, key, st) {
  st.fails += 1;
  if (st.fails >= LOCK_AFTER) { st.lockedUntil = Date.now() + LOCK_MS; st.fails = 0; }
  await env.CARDS.put(key, JSON.stringify(st), { expirationTtl: 3600 });
  return st.lockedUntil > Date.now();
}
async function checkCode(req, env, card, code) {
  const key = "lock:" + card.token + ":" + await ipHash(req);
  const { raw, st, locked } = await lockState(env, key);
  if (locked) return { ok: false, locked: true };
  const ok = typeof code === "string" && timingSafeEqual(await codeHash(env, card.token, code), card.codeHash || "");
  if (ok) { if (raw) await env.CARDS.delete(key); return { ok: true }; }
  return { ok: false, locked: await recordFail(env, key, st) };
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname;
    try {
      if (!path.startsWith("/api/")) {
        if (env.ASSETS) return env.ASSETS.fetch(req);
        return new Response("Not found", { status: 404 });
      }
      if (path === "/api/health") return json({ ok: true });
      if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
      if (!env.CARDS) return json({ error: "kv_not_bound" }, 500);
      let body = {};
      try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }

      // 管理员登录
      if (path === "/api/admin/login") {
        if (!env.ADMIN_PASSWORD) return json({ error: "admin_password_not_set" }, 500);
        const ok = typeof body.password === "string" &&
          timingSafeEqual(await sha256hex(body.password), await sha256hex(env.ADMIN_PASSWORD));
        if (!ok) return json({ error: "wrong_password" }, 401);
        return json({ ok: true, session: await makeSession(env) });
      }
      // 管理员建卡（第一层）
      if (path === "/api/admin/cards") {
        if (!(await isAdmin(req, env))) return json({ error: "unauthorized" }, 401);
        const input = validateCardInput(body, true);
        if (!input) return json({ error: "invalid_input" }, 400);
        const token = await newUniqueToken(env);
        const code = await newUniqueCode(env);
        const idxKey = await codeIndexKey(env, code);
        const card = { token, ...input, layer: 1, parent: null, codeIdx: idxKey,
                       codeHash: await codeHash(env, token, code), createdAt: Date.now() };
        await env.CARDS.put("card:" + token, JSON.stringify(card));
        await env.CARDS.put(idxKey, token);
        return json({ ok: true, token, code, url: url.origin + "/?t=" + token, homeUrl: url.origin + "/" });
      }
      // 管理员重置验证码
      if (path === "/api/admin/reset-code") {
        if (!(await isAdmin(req, env))) return json({ error: "unauthorized" }, 401);
        const card = await getCard(env, body.token);
        if (!card || card.layer !== 1) return json({ error: "not_found" }, 404);
        const code = await newUniqueCode(env);
        const idxKey = await codeIndexKey(env, code);
        if (card.codeIdx) await env.CARDS.delete(card.codeIdx);
        card.codeIdx = idxKey;
        card.codeHash = await codeHash(env, card.token, code);
        await env.CARDS.put("card:" + card.token, JSON.stringify(card));
        await env.CARDS.put(idxKey, card.token);
        return json({ ok: true, token: card.token, code });
      }
      // 首页输验证码进自己的贺卡（按码查卡）
      if (path === "/api/open-by-code") {
        const code = typeof body.code === "string" ? body.code.trim() : "";
        const key = "lock:bycode:" + await ipHash(req);
        const { raw, st, locked } = await lockState(env, key);
        if (locked) return json({ ok: false, error: "locked" }, 429);
        let card = null;
        if (/^\d{6}$/.test(code)) {
          const token = await env.CARDS.get(await codeIndexKey(env, code));
          if (token) card = await getCard(env, token);
        }
        const ok = card && card.layer === 1 &&
          timingSafeEqual(await codeHash(env, card.token, code), card.codeHash || "");
        if (!ok) {
          const nowLocked = await recordFail(env, key, st);
          return json({ ok: false, error: nowLocked ? "locked" : "wrong_code" }, nowLocked ? 429 : 401);
        }
        if (raw) await env.CARDS.delete(key);
        return json({ ok: true, token: card.token, card: publicCard(card) });
      }
      // 打开贺卡
      if (path === "/api/card/open") {
        const card = await getCard(env, body.token);
        if (!card) return json({ error: "not_found" }, 404);
        if (card.layer === 2) return json({ ok: true, card: publicCard(card) });
        if (!body.code) return json({ ok: false, needCode: true });
        const r = await checkCode(req, env, card, body.code);
        if (!r.ok) return json({ ok: false, needCode: true, error: r.locked ? "locked" : "wrong_code" }, r.locked ? 429 : 401);
        return json({ ok: true, card: publicCard(card) });
      }
      // A 转送给朋友（不限次数；朋友层拒绝）
      if (path === "/api/card/forward") {
        const card = await getCard(env, body.token);
        if (!card) return json({ error: "not_found" }, 404);
        if (card.layer !== 1) return json({ error: "cannot_forward" }, 403);
        const r = await checkCode(req, env, card, body.code);
        if (!r.ok) return json({ error: r.locked ? "locked" : "wrong_code" }, r.locked ? 429 : 401);
        const input = validateCardInput({ ...body, from: card.to }, true);
        if (!input) return json({ error: "invalid_input" }, 400);
        const token = await newUniqueToken(env);
        const friend = { token, ...input, from: card.to, layer: 2, parent: card.token,
                         codeHash: null, createdAt: Date.now() };
        await env.CARDS.put("card:" + token, JSON.stringify(friend));
        return json({ ok: true, token, url: url.origin + "/?t=" + token });
      }
      return json({ error: "not_found" }, 404);
    } catch (e) {
      return json({ error: "server_error" }, 500);
    }
  },
};
