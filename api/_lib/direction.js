"use strict";
// Un seul profil direction. Sa session est liée au cookie d'équipe et à des secrets indépendants.
const crypto = require("node:crypto");
const ds = require("./datastore");
const { httpError } = require("./http");
const ttl = 15 * 60;
const cookie = "combray_direction";
const key = () => (process.env.FINANCE_TOTP_SECRET || "").replace(/\s/g,"").toUpperCase();
const configured = () => /^[A-Z2-7]{32}$/.test(key()) && process.env.FINANCE_PASSWORD?.length >= 16 &&
  process.env.FINANCE_PASSWORD !== process.env.ADMIN_PASSWORD;

function equal(a, b) {
  const digest = x => crypto.createHash("sha256").update(String(x)).digest();
  return crypto.timingSafeEqual(digest(a), digest(b));
}

// RFC 6238, SHA-1, 6 chiffres, pas de 30 secondes, clé Base32 de 160 bits.
function totp(secret, step) {
  const bits = [...secret].map(c => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5,"0")).join("");
  const raw = Buffer.from(bits.match(/.{8}/g).map(x => parseInt(x,2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = crypto.createHmac("sha1", raw).update(counter).digest();
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1000000).padStart(6,"0");
}

function signature(req, expires) {
  const session = req.headers.cookie?.split(/;\s*/).find(x => x.startsWith("combray_admin="));
  return crypto.createHmac("sha256", key()).update(JSON.stringify([process.env.FINANCE_PASSWORD, session, expires])).digest("base64url");
}

function expiry(req) {
  if (!configured()) return 0;
  const token = req.headers.cookie?.split(/;\s*/).find(x => x.startsWith(cookie+"="))?.slice(cookie.length+1);
  if (!token) return 0;
  const [expires, mac] = token.split(".");
  return Number(expires) > Date.now() && equal(mac,signature(req,expires)) ? Number(expires) : 0;
}

function header(req, expires) {
  const secure = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || "") && !process.env.VERCEL ? "" : "; Secure";
  const token = expires ? expires+"."+signature(req,String(expires)) : "";
  return cookie+"="+token+"; Path=/api/admin/finance; HttpOnly; SameSite=Strict; Max-Age="+(expires ? ttl : 0)+secure;
}

async function unlock(req, body) {
  if (!configured()) throw httpError(403,"Accès direction non configuré.");
  const now = Date.now(), step = Math.floor(now/30000);
  const old = await ds.getDoc("finance-acces");
  const attempts = (old.data?.attempts || []).filter(t => t > now-300000);
  if (attempts.length >= 5) throw httpError(429,"Trop d’essais. Réessayez dans cinq minutes.");
  const valid = [step-1,step,step+1].find(n => equal(totp(key(),n),body.code));
  const ok = valid > (old.data?.step || 0) && equal(body.password,process.env.FINANCE_PASSWORD);
  await ds.putDoc("finance-acces", { step: ok ? valid : old.data?.step || 0, attempts: ok ? [] : [...attempts,now] },old.version,"direction");
  if (!ok) throw httpError(403,"Mot de passe ou code incorrect, expiré ou déjà utilisé.");
  return now + ttl * 1000;
}

module.exports = { configured, expiry, header, unlock, totp };
