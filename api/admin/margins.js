"use strict";
// GET : ingrédients, coûts et recettes (document « marges », Supabase). PUT { margins, base } : enregistre.
const auth = require("../_lib/auth");
const ds = require("../_lib/datastore");
const S = require("../../sales-model.js");
const { send, readJson, sameOrigin, handle, httpError } = require("../_lib/http");

const DOC = "marges";

module.exports = handle(async (req, res) => {
  const user = auth.session(req);
  if (!user) throw httpError(401, "Session expirée : reconnectez-vous.");
  if (req.method === "GET") {
    const { data, version } = await ds.getDoc(DOC);
    return send(res, 200, { margins: S.validateMargins(data || {}).margins, version });
  }
  if (req.method !== "PUT") throw httpError(405, "Méthode non prise en charge.");
  if (!sameOrigin(req)) throw httpError(403, "Requête refusée.");
  const body = await readJson(req);
  const checked = S.validateMargins(body.margins);
  if (!checked.ok) throw httpError(422, "Certaines informations sont à corriger.", { errors: checked.errors });
  const version = await ds.putDoc(DOC, checked.margins, body.base ?? null, user.name);
  send(res, 200, { margins: checked.margins, version });
});
