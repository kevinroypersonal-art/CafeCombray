"use strict";
// Petits utilitaires HTTP communs aux fonctions de /api/admin (Vercel, Node).

function send(res, status, body, headers) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex");
  Object.entries(headers || {}).forEach(([k, v]) => res.setHeader(k, v));
  res.end(JSON.stringify(body));
}

/** Corps JSON (≤ 200 Ko). Vercel le fournit déjà dans req.body ; le serveur local non. */
async function readJson(req) {
  if (req.body !== undefined && typeof req.body === "object") return req.body;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 200 * 1024) throw Object.assign(new Error("Requête trop volumineuse."), { status: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); }
  catch { throw Object.assign(new Error("JSON invalide."), { status: 400 }); }
}

/**
 * Une écriture vient-elle bien de l'administration ? Le cookie est SameSite=Strict ; on exige en plus un corps JSON
 * (pas de formulaire d'un autre site) et, quand le navigateur l'envoie, une origine identique à l'hôte.
 */
function sameOrigin(req) {
  if (!/^application\/json/.test(req.headers["content-type"] || "")) return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

function handle(fn) {
  return async (req, res) => {
    try { await fn(req, res); }
    catch (e) {
      const status = e.status || 500;
      if (status >= 500) console.error(e);
      send(res, status, { error: status >= 500 && !e.expose ? "Erreur du serveur. Réessayez dans un instant." : e.message, ...(e.extra || {}) });
    }
  };
}

function httpError(status, message, extra) { return Object.assign(new Error(message), { status, expose: true, extra }); }

module.exports = { send, readJson, sameOrigin, handle, httpError };
