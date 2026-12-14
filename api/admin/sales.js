"use strict";
// GET ?from=AAAA-MM-JJ&to=AAAA-MM-JJ : jours agrégés de la période et état de la synchronisation.
// POST : un morceau de synchronisation SumUp (l'administration rappelle tant que `done` est faux).
const auth = require("../_lib/auth");
const sync = require("../_lib/sync");
const sumup = require("../_lib/sumup");
const { send, sameOrigin, handle, httpError } = require("../_lib/http");
const S = require("../../sales-model.js");

const ISO = /^\d{4}-\d{2}-\d{2}$/;

module.exports = handle(async (req, res) => {
  if (!auth.session(req)) throw httpError(401, "Session expirée : reconnectez-vous.");

  if (req.method === "GET") {
    const q = new URL(req.url, "http://x").searchParams;
    const from = q.get("from"), to = q.get("to");
    if (!ISO.test(from || "") || !ISO.test(to || "") || from > to || S.daysBetween(from, to) > 800) throw httpError(400, "Période invalide.");
    const [days, status] = await Promise.all([sync.readDays(from, to), sync.status()]);
    return send(res, 200, { days, status });
  }

  if (req.method !== "POST") throw httpError(405, "Méthode non prise en charge.");
  if (!sameOrigin(req)) throw httpError(403, "Requête refusée.");
  if (!sumup.configured()) throw httpError(503, "SumUp non configuré : ajoutez SUMUP_API_KEY dans les variables d'environnement Vercel.");
  try {
    const out = await sync.runSync({ budgetMs: 40000 });
    send(res, 200, { ...out, status: await sync.status() });
  } catch (e) {
    if (e instanceof sumup.SumUpError) throw httpError(502, e.message);
    throw e;
  }
});

