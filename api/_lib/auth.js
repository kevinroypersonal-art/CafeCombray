"use strict";
// Session de l'administration : un mot de passe d'équipe (ADMIN_PASSWORD) et le prénom de la personne, gardés dans un
// cookie signé (HMAC-SHA256), HttpOnly et SameSite=Strict. Changer ADMIN_PASSWORD (ou ADMIN_SECRET) déconnecte tout le monde.
const crypto = require("node:crypto");

const COOKIE = "combray_admin";
const MAX_AGE = 30 * 24 * 3600; // 30 jours

function secret() {
  const password = process.env.ADMIN_PASSWORD || "";
  if (password.length < 12) return null;
  return crypto.createHash("sha256").update("combray-admin\0" + (process.env.ADMIN_SECRET || "") + "\0" + password).digest();
}

function configured() { return !!secret(); }

function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const mac = crypto.createHmac("sha256", secret()).update(body).digest("base64url");
  return body + "." + mac;
}

function verify(token) {
  const key = secret();
  if (!key || typeof token !== "string") return null;
  const [body, mac] = token.split(".");
  if (!body || !mac) return null;
  const expected = crypto.createHmac("sha256", key).update(body).digest();
  const given = Buffer.from(mac, "base64url");
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    return data.exp > Date.now() / 1000 ? data : null;
  } catch { return null; }
}

function checkPassword(given) {
  const expected = process.env.ADMIN_PASSWORD || "";
  const a = crypto.createHash("sha256").update(String(given)).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return expected.length >= 12 && crypto.timingSafeEqual(a, b);
}

function readCookie(req) {
  const header = req.headers.cookie || "";
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === COOKIE) return v.join("=");
  }
  return null;
}

/** La personne connectée ({ name }), ou null. */
function session(req) {
  const data = verify(readCookie(req));
  return data ? { name: data.name } : null;
}

function secureFlag(req) {
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || "");
  return local ? "" : "; Secure";
}

function sessionCookie(req, name) {
  const token = sign({ name, sid: crypto.randomUUID(), exp: Math.floor(Date.now() / 1000) + MAX_AGE });
  return `${COOKIE}=${token}; Path=/api/admin; HttpOnly; SameSite=Strict; Max-Age=${MAX_AGE}${secureFlag(req)}`;
}

function clearCookie(req) { return `${COOKIE}=; Path=/api/admin; HttpOnly; SameSite=Strict; Max-Age=0${secureFlag(req)}`; }

module.exports = { configured, checkPassword, session, sessionCookie, clearCookie };
