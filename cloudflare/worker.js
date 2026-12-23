import { DurableObject } from "cloudflare:workers";
// IndyGames API: ucty, zebricky, denni kviz, profilovky (D1) a zive mistnosti (Durable Objects).
const ORIGINS = new Set(["https://indygames.cz", "https://www.indygames.cz"]);
const CLIENT_ID = "245842432072-e3biuojfog6lrjf6mom4i4jul35qeb1q.apps.googleusercontent.com";
// Stara databaze: jen k dohledani puvodniho profilu hrace, ktery se tam prihlasil pres Google.
const OLD = "https://nueprvtkefezraibnlyo.supabase.co", OLD_KEY = "sb_publishable_kEir70MApmMucBkp5BHpzg_jhDettKH";
const SESSION_MS = 14 * 864e5;
const PROFILE = ["id", "name", "company", "position", "fav_hw", "os_religion", "coffee_cups", "debug_style", "superpower", "avatar_url"];
const EDITABLE = PROFILE.slice(1);
const enc = new TextEncoder();
class Fail extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }
const hex = b => Array.from(new Uint8Array(b), x => x.toString(16).padStart(2, "0")).join("");
const sha = async s => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b)));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const unurl = s => unb64(s.replace(/-/g, "+").replace(/_/g, "/"));
const same = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
const day = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Prague" }).format(new Date());
const pick = u => Object.fromEntries(PROFILE.map(k => [k, u[k] ?? null]));
const rawIp = req => req.headers.get("cf-connecting-ip") || "?";
// Do databaze jde jen otisk adresy, ktery se kazdy den meni.
const ipOf = async req => (await sha(day() + "|indygames|" + rawIp(req))).slice(0, 32);
async function throttle(binding, req) {
  if (binding && !(await binding.limit({ key: rawIp(req) })).success) throw new Fail(429, "PT429", "Příliš mnoho požadavků. Zkus to za minutu.");
}
async function readText(req, max) {
  if (Number(req.headers.get("content-length") || 0) > max) throw new Fail(413, "TOO_BIG", "Příliš velká data.");
  const out = []; let n = 0;
  if (req.body) for await (const c of req.body) { n += c.byteLength; if (n > max) throw new Fail(413, "TOO_BIG", "Příliš velká data."); out.push(c); }
  return new TextDecoder().decode(await new Blob(out).arrayBuffer());
}

async function limit(env, key, max, ms, message) {
  const now = Date.now();
  const r = await env.DB.prepare("INSERT INTO limits(k,start,n) VALUES(?1,?2,1) ON CONFLICT(k) DO UPDATE SET n=CASE WHEN start<?3 THEN 1 ELSE n+1 END,start=CASE WHEN start<?3 THEN ?2 ELSE start END RETURNING n").bind(key, now, now - ms).first();
  if (Math.random() < 0.01) await env.DB.prepare("DELETE FROM limits WHERE start<?").bind(now - 864e5).run();
  if (r.n > max) throw new Fail(429, "PT429", message || "Příliš mnoho požadavků. Zkus to za chvíli.");
}

/* ---- hesla ---- */
async function hashPassword(pw) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return "pbkdf2$100000$" + b64(salt) + "$" + b64(await derive(pw, salt, 100000));
}
async function derive(pw, salt, iterations) {
  const key = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]);
  return crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
}
async function checkPassword(pw, stored) {
  if (!stored) return false;
  if (stored.startsWith("pbkdf2$")) { const [, n, salt, h] = stored.split("$"); return same(b64(await derive(pw, unb64(salt), Number(n))), h); }
  return bcryptCheck(pw, stored);
}
// bcrypt pro prevzata hesla; pocatecni tabulky Blowfish jsou cislice pi.
let PI;
function piWords() {
  if (PI) return PI;
  const one = 1n << 33408n;
  const at = x => { let t = one / x, s = t, k = 1n, g = -1n; const q = x * x; while (t) { t /= q; k += 2n; s += g * (t / k); g = -g; } return s; };
  const h = ((16n * at(5n) - 4n * at(239n) - 3n * one) >> 64n).toString(16).padStart(8336, "0");
  const w = new Int32Array(1042); for (let i = 0; i < 1042; i++) w[i] = parseInt(h.slice(i * 8, i * 8 + 8), 16) | 0;
  return PI = w;
}
const BC = "./ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
export function bcryptCheck(pw, stored) {
  const m = /^\$2[abxy]\$(\d\d)\$([.\/A-Za-z0-9]{22})([.\/A-Za-z0-9]{31})$/.exec(stored);
  if (!m || Number(m[1]) > 12) return false;
  const raw = []; let acc = 0, nb = 0;
  for (const c of m[2]) { acc = (acc << 6) | BC.indexOf(c); nb += 6; if (nb >= 8) { nb -= 8; raw.push((acc >> nb) & 255); acc &= (1 << nb) - 1; } }
  const word = (b, i) => { let w = 0; for (let k = 0; k < 4; k++) w = (w << 8) | b[(i * 4 + k) % b.length]; return w | 0; };
  const key = [...enc.encode(pw), 0].slice(0, 72);
  const sw = [0, 1, 2, 3].map(i => word(raw.slice(0, 16), i)), kw = [], s18 = [];
  for (let i = 0; i < 18; i++) { kw.push(word(key, i)); s18.push(sw[i & 3]); }
  const init = piWords(), P = init.slice(0, 18), S = init.slice(18); let L = 0, R = 0;
  const run = (l, r) => {
    l ^= P[0];
    for (let i = 1; i < 17; i += 2) {
      r ^= (((S[l >>> 24] + S[256 | (l >>> 16 & 255)]) ^ S[512 | (l >>> 8 & 255)]) + S[768 | (l & 255)]) ^ P[i];
      l ^= (((S[r >>> 24] + S[256 | (r >>> 16 & 255)]) ^ S[512 | (r >>> 8 & 255)]) + S[768 | (r & 255)]) ^ P[i + 1];
    }
    L = r ^ P[17]; R = l;
  };
  const expand = (k, salted) => {
    for (let i = 0; i < 18; i++) P[i] ^= k[i];
    let j = 0; L = 0; R = 0;
    const step = () => { if (salted) { L ^= sw[j & 3]; R ^= sw[(j + 1) & 3]; j += 2; } run(L, R); };
    for (let i = 0; i < 18; i += 2) { step(); P[i] = L; P[i + 1] = R; }
    for (let i = 0; i < 1024; i += 2) { step(); S[i] = L; S[i + 1] = R; }
  };
  expand(kw, true);
  for (let n = 1 << Number(m[1]); n > 0; n--) { expand(kw, false); expand(s18, false); }
  const text = enc.encode("OrpheanBeholderScryDoubt"), out = [];
  for (let j = 0; j < 6; j += 2) { L = word(text, j); R = word(text, j + 1); for (let i = 0; i < 64; i++) run(L, R); for (const w of [L, R]) out.push(w >>> 24, w >>> 16 & 255, w >>> 8 & 255, w & 255); }
  let s = ""; acc = 0; nb = 0;
  for (const b of out.slice(0, 23)) { acc = (acc << 8) | b; nb += 8; while (nb >= 6) { nb -= 6; s += BC[(acc >> nb) & 63]; acc &= (1 << nb) - 1; } }
  if (nb) s += BC[(acc << (6 - nb)) & 63];
  return same(s, m[3]);
}

/* ---- relace a ucty ---- */
async function issue(env, uid) {
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires_at<=?").bind(Date.now()),
    env.DB.prepare("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)").bind(await sha(token), uid, Date.now() + SESSION_MS)]);
  return token;
}
async function session(req, env) {
  const t = req.headers.get("x-indy-session") || "";
  if (!/^[0-9a-f]{64}$/.test(t)) return null;
  const h = await sha(t);
  const r = await env.DB.prepare("SELECT s.user_id id,u.name FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?").bind(h, Date.now()).first();
  return r ? { ...r, hash: h } : null;
}
async function need(req, env) { const s = await session(req, env); if (!s) throw new Fail(401, "42501", "Přihlas se znovu."); return s; }

async function oldCall(path, body, bearer) {
  let r;
  try { r = await fetch(OLD + path, { method: "POST", headers: { apikey: OLD_KEY, "content-type": "application/json", ...(bearer ? { authorization: "Bearer " + bearer } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) }); }
  catch { throw new Fail(503, "OLD_DB", "Starší účet teď nejde ověřit. Zkus to prosím za chvíli."); }
  if (r.status === 429) throw new Fail(429, "PT429", "Příliš mnoho pokusů. Zkus přihlášení za 15 minut.");
  if (!r.ok) throw new Fail(503, "OLD_DB", "Starší účet teď nejde ověřit. Zkus to prosím za chvíli.");
  return r.json();
}
const tidy = n => String(n ?? "").normalize("NFKC").trim().replace(/\s+/g, " ");
const nameKey = n => tidy(n).toLowerCase();
// Zadne neviditelne znaky ani michani latinky s azbukou nebo rectinou: nikdo se nema vydavat za jineho hrace.
function cleanName(n) {
  const s = tidy(n), latin = /\p{Script=Latin}/u.test(s), other = /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(s);
  return s.length >= 2 && s.length <= 20 && /[\p{L}\p{N}]/u.test(s) && !/[\p{C}\u115f\u1160\u2800\u3164\uffa0]/u.test(s) && !(latin && other) ? s : null;
}
const okPassword = p => typeof p === "string" && p.length >= 8 && enc.encode(p).length <= 72;

async function login(req, env, b) {
  const name = String(b.p_name ?? ""), pw = String(b.p_password ?? "");
  const who = await sha(nameKey(name)), from = await ipOf(req), many = "Příliš mnoho pokusů. Zkus přihlášení za 15 minut.";
  await limit(env, "li:" + from, 150, 9e5, many);
  await limit(env, "ln:" + who.slice(0, 32) + from, 20, 9e5, many); // cizi pokusy odjinud majitele uctu nezamknou
  await limit(env, "l:" + who, 600, 9e5, many);
  if (!name || name.length > 100 || enc.encode(pw).length > 72) return [];
  const u = await env.DB.prepare("SELECT * FROM users WHERE name_key=?").bind(nameKey(name)).first();
  if (u?.password) {
    if (!await checkPassword(pw, u.password)) return [];
    if (u.password.startsWith("$2")) await env.DB.prepare("UPDATE users SET password=? WHERE id=?").bind(await hashPassword(pw), u.id).run();
  } else return []; // neznama prezdivka nebo ucet jen pres Google
  return [{ ...pick(u), session_token: await issue(env, u.id) }];
}

async function register(req, env, b) {
  await limit(env, "r:" + await ipOf(req), 30, 36e5);
  const name = cleanName(b.p_name), pw = b.p_password, p = b.p_profile && typeof b.p_profile === "object" ? b.p_profile : {};
  if (!okPassword(pw)) throw new Fail(400, "22023", "Heslo musí mít alespoň 8 znaků, nejvýše 72 bajtů.");
  if (!name) throw new Fail(400, "22023", "Přezdívka musí mít 2–20 běžných znaků, bez neviditelných a bez míchání abeced.");
  const id = crypto.randomUUID();
  const extra = PROFILE.slice(2, 9).map(k => p[k] == null ? null : String(p[k]).slice(0, 200));
  try {
    await env.DB.prepare("INSERT INTO users(id,name,name_key,password,company,position,fav_hw,os_religion,coffee_cups,debug_style,superpower,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind(id, name, nameKey(name), await hashPassword(pw), ...extra, new Date().toISOString()).run();
  } catch (e) { if (/UNIQUE/i.test(e.message)) throw new Fail(409, "23505", "Tato přezdívka je již obsazená."); throw e; }
  const u = await env.DB.prepare("SELECT * FROM users WHERE id=?").bind(id).first();
  return [{ ...pick(u), session_token: await issue(env, id) }];
}

async function googleClaims(token, nonce) {
  const bad = () => new Fail(401, "42501", "Google přihlášení se nepodařilo ověřit. Zkus to znovu.");
  const parts = String(token || "").split("."); if (parts.length !== 3 || token.length > 8000) throw bad();
  let head, c; try { head = JSON.parse(new TextDecoder().decode(unurl(parts[0]))); c = JSON.parse(new TextDecoder().decode(unurl(parts[1]))); } catch { throw bad(); }
  if (head.alg !== "RS256") throw bad();
  const keys = (await (await fetch("https://www.googleapis.com/oauth2/v3/certs", { cf: { cacheTtl: 3600, cacheEverything: true } })).json()).keys;
  const jwk = keys.find(k => k.kid === head.kid); if (!jwk) throw bad();
  const key = await crypto.subtle.importKey("jwk", { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: "RS256", ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  let sig; try { sig = unurl(parts[2]); } catch { throw bad(); }
  if (!await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, sig, enc.encode(parts[0] + "." + parts[1]))) throw bad();
  const now = Date.now() / 1000;
  if (!["https://accounts.google.com", "accounts.google.com"].includes(c.iss) || c.aud !== CLIENT_ID || !(c.exp > now - 60) || !c.sub || c.email_verified !== true) throw bad();
  if (!nonce || c.nonce !== await sha(String(nonce))) throw bad();
  return c;
}
async function google(req, env, b) {
  await limit(env, "g:" + await ipOf(req), 60, 9e5);
  const c = await googleClaims(b.token, b.nonce);
  let pid = (await env.DB.prepare("SELECT player_id FROM google_accounts WHERE sub=?").bind(c.sub).first())?.player_id;
  if (!pid) {
    // Hrac, ktery se pres Google prihlasil jeste ve stare databazi, dostane svuj puvodni profil.
    const loose = await env.DB.prepare("SELECT count(*) n FROM users WHERE legacy=1 AND substr(id,1,7)='google_' AND id NOT IN (SELECT player_id FROM google_accounts)").first();
    if (loose.n) {
      try {
        const s = await oldCall("/auth/v1/token?grant_type=id_token", { provider: "google", id_token: b.token, nonce: b.nonce });
        const old = await oldCall("/rest/v1/rpc/secure_google_login", {}, s.access_token);
        const hit = old?.id && await env.DB.prepare("SELECT id FROM users WHERE id=? AND legacy=1 AND id NOT IN (SELECT player_id FROM google_accounts)").bind(old.id).first();
        if (hit) pid = hit.id;
      } catch {}
    }
    const now = new Date().toISOString();
    if (!pid) {
      pid = "google_" + crypto.randomUUID();
      const tag = (await sha(c.sub)).slice(0, 15), base = cleanName(tidy(c.name).replace(/\p{C}/gu, "").slice(0, 20)) || "Hráč";
      const pic = /^https:\/\//.test(c.picture || "") ? String(c.picture).slice(0, 500) : null;
      let done = false;
      for (const n of [base, base.slice(0, 11) + "_" + tag.slice(0, 8), "Hráč_" + tag]) {
        try { await env.DB.prepare("INSERT INTO users(id,name,name_key,avatar_url,created_at) VALUES(?,?,?,?,?)").bind(pid, n, nameKey(n), pic, now).run(); done = true; break; }
        catch (e) { if (!/UNIQUE/i.test(e.message)) throw e; }
      }
      if (!done) throw new Fail(409, "23505", "Profil se nepodařilo založit. Zkus to znovu.");
    }
    await env.DB.prepare("INSERT INTO google_accounts(sub,player_id,created_at) VALUES(?,?,?)").bind(c.sub, pid, now).run();
  }
  const u = await env.DB.prepare("SELECT * FROM users WHERE id=?").bind(pid).first();
  return { ...pick(u), session_token: await issue(env, pid) };
}

async function changePassword(req, env, b) {
  const s = await need(req, env);
  if (s.id !== b.p_user_id) throw new Fail(403, "42501", "Přihlas se znovu.");
  if (!okPassword(b.p_new_password)) throw new Fail(400, "22023", "Heslo musí mít alespoň 8 znaků, nejvýše 72 bajtů.");
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET password=? WHERE id=?").bind(await hashPassword(b.p_new_password), s.id),
    env.DB.prepare("DELETE FROM sessions WHERE user_id=? AND token_hash<>?").bind(s.id, s.hash)]);
  return null;
}

/* ---- data ---- */
const BEST = "(SELECT game,user_id,user_name,score,detail,played_at FROM (SELECT *,ROW_NUMBER() OVER(PARTITION BY game,user_id ORDER BY score DESC,played_at) rn FROM minigame_scores) WHERE rn=1)";
const T = {
  users: { cols: [...PROFILE, "created_at", "cheater"], bool: ["cheater"] },
  scores: { cols: ["id", "user_id", "user_name", "date", "quiz_mode", "score", "correct", "total", "timestamp", "created_at", "time_saved", "perfect", "play_log", "suspect"], json: ["play_log"], bool: ["perfect", "suspect"] },
  minigame_scores: { cols: ["id", "user_id", "user_name", "game", "score", "detail", "played_at"], json: ["detail"] },
  minigame_leaderboard: { from: BEST, cols: ["game", "user_id", "user_name", "score", "detail", "played_at"], json: ["detail"] },
  monthly_champions: { cols: ["id", "month", "user_id", "user_name", "total_score", "days_played"] },
  map_stats: { cols: ["user_name", "rounds", "sum_km", "best_km", "close25", "perfect5", "total_pts", "games", "by_type", "updated_at"], json: ["by_type"] },
  questions: { cols: ["id", "cat", "q", "opts", "a", "mode", "explanation"], json: ["opts"] },
};
const badReq = m => new Fail(400, "PGRST100", m || "Neplatný dotaz.");
function shape(t, r) {
  for (const k of t.json || []) if (k in r && r[k] != null) { try { r[k] = JSON.parse(r[k]); } catch { r[k] = null; } }
  for (const k of t.bool || []) if (k in r) r[k] = !!r[k];
  return r;
}
async function select(env, b) {
  const t = Object.hasOwn(T, b.t) ? T[b.t] : null; if (!t) throw new Fail(404, "PGRST205", "Tabulka neexistuje.");
  const cols = !b.sel || b.sel === "*" ? t.cols : String(b.sel).split(",").map(x => x.trim());
  if (!cols.length || cols.some(c => !t.cols.includes(c))) throw badReq();
  const where = [], args = [], plain = x => x === null || ["string", "number", "boolean"].includes(typeof x), list = x => x == null ? [] : Array.isArray(x) && x.length <= 20 && x.every(Array.isArray) ? x : null;
  const filters = list(b.f), sorting = list(b.order); if (!filters || !sorting) throw badReq();
  for (const [op, c, v] of filters) {
    if (!t.cols.includes(c) || !(op === "in" ? Array.isArray(v) && v.every(plain) : plain(v))) throw badReq();
    if (op === "eq") { where.push(c + "=?"); args.push(typeof v === "boolean" ? +v : v); }
    else if (op === "ilike" && b.t === "users" && c === "name") { where.push("name_key=?"); args.push(nameKey(v)); }
    else if (op === "like") { where.push(c + " LIKE ?"); args.push(String(v)); }
    else if (op === "in" && Array.isArray(v) && v.length <= 100) { if (!v.length) return []; where.push(c + " IN (" + v.map(() => "?").join(",") + ")"); args.push(...v); }
    else throw badReq();
  }
  let sql = "SELECT " + cols.join(",") + " FROM " + (t.from || b.t) + (where.length ? " WHERE " + where.join(" AND ") : "");
  const ord = sorting.map(([c, asc]) => { if (!t.cols.includes(c)) throw badReq(); return c + (asc ? " ASC" : " DESC"); });
  if (ord.length) sql += " ORDER BY " + ord.join(",");
  sql += " LIMIT " + Math.min(5000, Math.max(0, Number.isInteger(b.limit) ? b.limit : 5000));
  return (await env.DB.prepare(sql).bind(...args).all()).results.map(r => shape(t, r));
}
// Horni meze jsou zhruba nasobky dosavadnich rekordu; zastavi nesmysly, ne sikovneho podvodnika.
const CAPS = { meteorrun: 1e5, codehunt: 1e4, colorduel: 2e4, memoryduel: 2e4, naval: 1e5, stopwatch: 1e6, targets: 5e4, balance: 1e5, tower: 5e5, slash: 5e5, mapbattle: 1e5, quizbattle: 1e5, stopbattle: 5e6, fiveten: 1e5, worldmap: 1e5, clickrace5: 1000, clickrace10: 2000, clickrace15: 3000, clickrace20: 4000 };
const QUIZ_MAX = 18300; // 15 x 1000 + kombo 13 x 100 + bezchybny kviz 2000
const int = (v, lo, hi, d = null) => { if (v == null) return d; v = Number(v); if (!Number.isFinite(v) || v < lo || v > hi) throw badReq("Neplatná hodnota."); return Math.round(v); };
const num = v => { if (v == null) return null; v = Number(v); if (!Number.isFinite(v)) throw badReq("Neplatná hodnota."); return v; };
const js = (v, max) => { if (v == null) return null; const s = JSON.stringify(v); if (s.length > max) throw badReq("Příliš velká data."); return s; };
const idOf = v => { v = String(v ?? ""); if (!/^[\w-]{1,64}$/.test(v)) throw badReq("Neplatné ID."); return v; };
const own = (s, id) => { if (id !== s.id) throw new Fail(403, "42501", "Zapisovat jde jen ke svému účtu."); };
const eqOf = (b, c) => (Array.isArray(b.f) ? b.f : []).find(x => Array.isArray(x) && x[0] === "eq" && x[1] === c)?.[2];

async function write(req, env, b) {
  const s = await need(req, env), v = Array.isArray(b.v) ? b.v[0] : b.v;
  if (!v || typeof v !== "object" || (Array.isArray(b.v) && b.v.length !== 1)) throw badReq();
  await limit(env, "w:" + s.id, 200, 6e5);
  const now = new Date().toISOString(), what = b.t + ":" + b.op;
  if (what === "minigame_scores:insert") {
    own(s, v.user_id);
    if (typeof v.game !== "string" || !Object.hasOwn(CAPS, v.game)) throw badReq("Neplatná hra.");
    const row = [s.id, s.name, v.game, int(v.score, 0, CAPS[v.game], 0), js(v.detail, 8000), now], q = "INSERT INTO minigame_scores(id,user_id,user_name,game,score,detail,played_at) VALUES(?,?,?,?,?,?,?)", id = idOf(v.id);
    try { await env.DB.prepare(q).bind(id, ...row).run(); }
    catch (e) {
      if (!/UNIQUE/i.test(e.message)) throw e;
      const o = await env.DB.prepare("SELECT user_id FROM minigame_scores WHERE id=?").bind(id).first();
      if (o?.user_id === s.id) throw new Fail(409, "23505", "Výsledek už je uložený.");
      await env.DB.prepare(q).bind(crypto.randomUUID(), ...row).run(); // dva hraci ve stejne milisekunde
    }
    return null;
  }
  if (what === "scores:insert" || what === "scores:update") {
    own(s, v.user_id);
    if (!/^\d{4}-\d\d-\d\d$/.test(v.date || "") || v.date > day() || Date.parse(day()) - Date.parse(v.date) > 864e5) throw badReq("Neplatné datum.");
    const mode = v.quiz_mode || "it"; if (!["it", "general", "film"].includes(mode)) throw badReq();
    const row = [s.name, int(v.score, 0, QUIZ_MAX, 0), int(v.correct, 0, 15, 0), int(v.total, 0, 15, 15), int(v.timestamp, 0, 1e14), int(v.time_saved, 0, 1e5, 0), v.perfect ? 1 : 0, js(v.play_log ?? [], 40000)];
    if (b.op === "update") {
      await env.DB.prepare("UPDATE scores SET user_name=?,score=?,correct=?,total=?,timestamp=?,time_saved=?,perfect=?,play_log=? WHERE id=? AND user_id=?").bind(...row, idOf(eqOf(b, "id")), s.id).run();
      return null;
    }
    try { await env.DB.prepare("INSERT INTO scores(user_name,score,correct,total,timestamp,time_saved,perfect,play_log,id,user_id,date,quiz_mode,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(...row, idOf(v.id), s.id, v.date, mode, now).run(); }
    catch (e) { if (/UNIQUE/i.test(e.message)) throw new Fail(409, "23505", "Dnešní výsledek už je uložený."); throw e; }
    return null;
  }
  if (what === "monthly_champions:insert") {
    // Vitez se pocita tady, hodnoty z prohlizece se neberou.
    if (!/^\d{4}-\d\d$/.test(v.month || "") || v.month >= day().slice(0, 7)) throw badReq();
    const w = await env.DB.prepare("SELECT s.user_id,max(s.user_name) user_name,sum(s.score) total,count(DISTINCT s.date) days FROM scores s LEFT JOIN users u ON u.id=s.user_id WHERE s.date LIKE ? AND coalesce(u.cheater,0)=0 GROUP BY s.user_id ORDER BY total DESC LIMIT 1").bind(v.month + "-%").first();
    if (w) await env.DB.prepare("INSERT OR IGNORE INTO monthly_champions(id,month,user_id,user_name,total_score,days_played) VALUES(?,?,?,?,?,?)").bind(v.month + "-" + w.user_id, v.month, w.user_id, w.user_name, w.total, w.days).run();
    return null;
  }
  if (what === "map_stats:upsert") {
    if (v.user_name !== s.name) throw new Fail(403, "42501", "Zapisovat jde jen ke svému účtu.");
    await env.DB.prepare("INSERT OR REPLACE INTO map_stats(user_name,rounds,sum_km,best_km,close25,perfect5,total_pts,games,by_type,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
      .bind(s.name, num(v.rounds), num(v.sum_km), num(v.best_km), num(v.close25), num(v.perfect5), num(v.total_pts), num(v.games), js(v.by_type, 8000), now).run();
    return null;
  }
  if (what === "users:update") {
    own(s, eqOf(b, "id"));
    const keys = EDITABLE.filter(k => k in v); if (!keys.length) throw new Fail(403, "42501", "Tento údaj nejde změnit.");
    const set = [], args = [];
    for (const k of keys) {
      let x = v[k] == null ? null : String(v[k]).slice(0, 500);
      if (k === "name") { x = cleanName(x); if (!x) throw badReq("Přezdívka musí mít 2–20 běžných znaků, bez neviditelných a bez míchání abeced."); set.push("name_key=?"); args.push(nameKey(x)); }
      if (k === "avatar_url" && x && x !== new URL(req.url).origin + "/avatars/" + s.id && !/^https:\/\/lh3\.googleusercontent\.com\/[\w.\/=-]+$/.test(x)) continue;
      set.push(k + "=?"); args.push(x);
    }
    if (set.length) try { await env.DB.prepare("UPDATE users SET " + set.join(",") + " WHERE id=?").bind(...args, s.id).run(); }
    catch (e) { if (/UNIQUE/i.test(e.message)) throw new Fail(409, "23505", "Tato přezdívka je již obsazená."); throw e; }
    return select(env, { t: "users", sel: "*", f: [["eq", "id", s.id]] });
  }
  throw new Fail(403, "42501", "Tohle nejde.");
}

/* ---- denni kviz ---- */
let DAILY;
async function daily(env) {
  const date = day(); if (DAILY?.date === date) return DAILY;
  const all = await select(env, { t: "questions", sel: "*", order: [["id", true]] });
  const seedOf = d => d.split("-").reduce((a, x) => a * 31 + parseInt(x), 0);
  const shuffle = (arr, seed) => { const a = [...arr]; let s = seed; for (let i = a.length - 1; i > 0; i--) { s = (s * 1664525 + 1013904223) & 0xffffffff; const j = Math.abs(s) % (i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const of = mode => {
    const pool = all.filter(q => q.mode === mode); if (pool.length < 15) return [];
    const used = new Set();
    for (let i = 1; i <= 6; i++) shuffle(pool, seedOf(new Date(Date.parse(date) - i * 864e5).toISOString().slice(0, 10))).slice(0, 15).forEach(q => used.add(q.id));
    const free = pool.filter(q => !used.has(q.id));
    return shuffle(free.length >= 15 ? free : pool, seedOf(date)).slice(0, 15);
  };
  return DAILY = { date, it: of("it"), general: of("general"), film: of("film") };
}

/* ---- profilovky ---- */
async function putAvatar(req, env) {
  const s = await need(req, env); await limit(env, "a:" + s.id, 20, 36e5);
  if (Number(req.headers.get("content-length") || 0) > 1e6) throw new Fail(413, "TOO_BIG", "Fotka je moc velká.");
  const d = new Uint8Array(await req.arrayBuffer()); if (!d.length || d.length > 1e6) throw new Fail(413, "TOO_BIG", "Fotka je moc velká.");
  const mime = d[0] === 0xff && d[1] === 0xd8 ? "image/jpeg" : d[0] === 0x89 && d[1] === 0x50 ? "image/png" : d[0] === 0x52 && d[8] === 0x57 ? "image/webp" : null;
  if (!mime) throw new Fail(415, "TYPE", "Tohle není fotka.");
  await env.DB.prepare("INSERT OR REPLACE INTO avatars(user_id,mime,data,updated_at) VALUES(?,?,?,?)").bind(s.id, mime, d, new Date().toISOString()).run();
  return { path: s.id };
}

/* ---- zive mistnosti ---- */
export class Room extends DurableObject {
  constructor(ctx, env) { super(ctx, env); this.rate = new WeakMap(); ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong")); }
  async fetch(req) {
    const key = new URL(req.url).searchParams.get("key") || crypto.randomUUID();
    if (this.ctx.getWebSockets().length >= 24) return new Response("full", { status: 503 });
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ key: key.slice(0, 64), ref: crypto.randomUUID(), at: Date.now(), meta: null });
    server.send(JSON.stringify({ t: "ok", s: this.state() }));
    if (!await this.ctx.storage.getAlarm()) await this.ctx.storage.setAlarm(Date.now() + 3e4);
    return new Response(null, { status: 101, webSocket: client });
  }
  state(skip) {
    const o = Object.create(null);
    for (const w of this.ctx.getWebSockets()) { if (w === skip || w.readyState !== 1) continue; const a = w.deserializeAttachment(); if (a?.meta) (o[a.key] ??= []).push({ ...a.meta, presence_ref: a.ref }); }
    return o;
  }
  all(text, skip) { for (const w of this.ctx.getWebSockets()) if (w !== skip && w.readyState === 1) { try { w.send(text); } catch {} } }
  presence(skip) { this.all(JSON.stringify({ t: "ps", s: this.state(skip) }), skip); }
  webSocketMessage(ws, m) {
    if (typeof m !== "string" || m.length > 1e6) return ws.close(1009, "too big");
    const now = Date.now(), r = this.rate.get(ws) || { at: now, n: 0, size: 0 }; if (now - r.at > 1e4) { r.at = now; r.n = 0; r.size = 0; } r.n++; r.size += m.length; this.rate.set(ws, r); if (r.size > 25e6) return ws.close(1008, "too much data"); if (r.n > 300) return;
    let d; try { d = JSON.parse(m); } catch { return; }
    if (d?.t === "b" && typeof d.e === "string") {
      this.all(JSON.stringify({ t: "b", e: d.e, p: d.p }), d.self ? null : ws);
      if (d.r) ws.send(JSON.stringify({ t: "ack", r: d.r }));
    } else if (d?.t === "track" || d?.t === "untrack") {
      const a = ws.deserializeAttachment(); a.meta = d.t === "track" && d.m && typeof d.m === "object" && JSON.stringify(d.m).length < 1200 ? d.m : null; ws.serializeAttachment(a);
      this.presence(); if (d.r) ws.send(JSON.stringify({ t: "ack", r: d.r }));
    }
  }
  webSocketClose(ws) { try { ws.close(); } catch {} this.presence(ws); }
  webSocketError(ws) { this.presence(ws); }
  async alarm() { // odpoji telefony, ktere zmizely bez rozlouceni
    let gone = false, live = 0;
    for (const w of this.ctx.getWebSockets()) {
      const last = Math.max(this.ctx.getWebSocketAutoResponseTimestamp(w)?.getTime() || 0, w.deserializeAttachment()?.at || 0);
      if (Date.now() - last > 7e4) { const a = w.deserializeAttachment(); if (a) { a.meta = null; w.serializeAttachment(a); } try { w.close(4000, "timeout"); } catch {} gone = true; } else live++;
    }
    if (gone) this.presence();
    if (live) await this.ctx.storage.setAlarm(Date.now() + 3e4);
  }
}

const RPC = { verify_password: login, register_user: register, google_login: google, change_password: changePassword,
  logout: async (req, env) => { const s = await session(req, env); if (s) await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(s.hash).run(); return null; } };

export default {
  async fetch(req, env) {
    const url = new URL(req.url), p = url.pathname, origin = req.headers.get("origin"), ok = ORIGINS.has(origin);
    const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", vary: "Origin", ...(ok ? { "access-control-allow-origin": origin } : {}) };
    const out = (d, status = 200, h = {}) => new Response(JSON.stringify(d), { status, headers: { ...headers, ...h } });
    try {
      if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...headers, "access-control-allow-methods": "GET,POST", "access-control-allow-headers": "content-type,x-indy-session,apikey,authorization", "access-control-max-age": "86400" } });
      if (p.startsWith("/rt/")) {
        const name = p.slice(4);
        if (req.headers.get("upgrade") !== "websocket") return out({ error: { code: "UPGRADE", message: "WebSocket" } }, 426);
        if (!ok || !/^[A-Za-z0-9-]{3,60}$/.test(name)) return out({ error: { code: "42501", message: "Nepovoleno." } }, 403);
        await throttle(env.RL_ROOM, req);
        return env.ROOM.get(env.ROOM.idFromName(name)).fetch(req);
      }
      if (req.method === "GET" && p === "/functions/v1/daily-quiz") return out(await daily(env));
      if (req.method === "GET" && p.startsWith("/avatars/")) {
        const a = await env.DB.prepare("SELECT mime,data FROM avatars WHERE user_id=?").bind(p.slice(9)).first();
        return a ? new Response(new Uint8Array(a.data), { headers: { "content-type": a.mime, "cache-control": "public,max-age=3600", "x-content-type-options": "nosniff", "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" } }) : out({ error: { code: "404", message: "Nenalezeno." } }, 404);
      }
      if (req.method === "GET" && p === "/health") return out({ ok: true, db: (await env.DB.prepare("SELECT count(*) n FROM users").first()).n > 0 });
      if (req.method !== "POST" || !ok) return out({ error: { code: "404", message: "Nenalezeno." } }, 404);
      await throttle(env.RL_API, req);
      if (p === "/avatar") return out({ data: await putAvatar(req, env) });
      const text = await readText(req, 2e5); let body; try { body = JSON.parse(text); } catch { throw badReq(); }
      if (!body || typeof body !== "object") throw badReq();
      if (p.startsWith("/rpc/") && Object.hasOwn(RPC, p.slice(5))) return out({ data: await RPC[p.slice(5)](req, env, body) });
      if (p === "/q") return out({ data: body.op === "select" ? await select(env, body) : await write(req, env, body) });
      return out({ error: { code: "404", message: "Nenalezeno." } }, 404);
    } catch (e) {
      if (e instanceof Fail) return out({ error: { code: e.code, message: e.message } }, e.status);
      console.error(p, e?.stack || e);
      return out({ error: { code: "500", message: "Chyba serveru. Zkus to znovu." } }, 500);
    }
  }
};
