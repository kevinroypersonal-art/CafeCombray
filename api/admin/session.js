"use strict";
// GET : qui est connecté. POST { name, password } : connexion. DELETE : déconnexion.
const auth = require("../_lib/auth");
const { send, readJson, sameOrigin, handle, httpError } = require("../_lib/http");

module.exports = handle(async (req, res) => {
  if (req.method === "GET") {
    return send(res, 200, { user: auth.session(req), configured: auth.configured() });
  }
  if (!sameOrigin(req)) throw httpError(403, "Requête refusée.");
  if (req.method === "DELETE") return send(res, 200, { user: null }, { "Set-Cookie": [auth.clearCookie(req), require("../_lib/direction").header(req,0)] });
  if (req.method !== "POST") throw httpError(405, "Méthode non prise en charge.");

  if (!auth.configured()) throw httpError(503, "Administration non configurée : définissez ADMIN_PASSWORD (12 caractères au moins) sur Vercel.");
  const body = await readJson(req);
  const name = String(body.name || "").replace(/[^\p{L}\p{N} .'-]/gu, "").trim().slice(0, 30);
  if (!name) throw httpError(400, "Indiquez votre prénom : il signe vos modifications dans le journal.");
  if (!auth.checkPassword(body.password || "")) {
    await new Promise(r => setTimeout(r, 1200)); // ralentit les essais en série
    throw httpError(401, "Mot de passe incorrect.");
  }
  send(res, 200, { user: { name } }, { "Set-Cookie": auth.sessionCookie(req, name) });
});
