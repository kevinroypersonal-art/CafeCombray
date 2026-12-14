"use strict";
// GET : contenus du site (?version=<id> : une version du journal, pour la restaurer).
// PUT { content, base } : publie, si personne n'a publié depuis `base`.
const auth = require("../_lib/auth");
const store = require("../_lib/store");
const Model = require("../../content-model.js");
const { send, readJson, sameOrigin, handle, httpError } = require("../_lib/http");

module.exports = handle(async (req, res) => {
  const user = auth.session(req);
  if (!user) throw httpError(401, "Session expirée : reconnectez-vous.");

  if (req.method === "GET") {
    const at = new URL(req.url, "http://x").searchParams.get("version") || undefined;
    const { text, version } = await store.read(at);
    let content;
    try { content = Model.validate(Model.parse(text)).content; }
    catch (e) { throw httpError(500, "config.js illisible : " + e.message); }
    return send(res, 200, { content, version, mode: store.mode() });
  }

  if (req.method !== "PUT") throw httpError(405, "Méthode non prise en charge.");
  if (!sameOrigin(req)) throw httpError(403, "Requête refusée.");
  const body = await readJson(req);
  const checked = Model.validate(body.content);
  if (!checked.ok) throw httpError(422, "Certaines informations sont à corriger.", { errors: checked.errors });
  if (typeof body.base !== "string") throw httpError(400, "Version de départ manquante.");

  const current = await store.read();
  if (current.version !== body.base) throw httpError(409, "Le site a été modifié entre-temps. Rechargez pour repartir de la dernière version.", { conflict: true });
  let previous;
  try { previous = Model.parse(current.text); } catch { previous = Model.EMPTY; }
  const changes = Model.describeChanges(previous, checked.content);
  if (!changes.length) return send(res, 200, { version: current.version, changes, text: current.text, unchanged: true });

  const text = Model.serialize(checked.content);
  const out = await store.write(text, body.base, user.name, changes);
  send(res, 200, { version: out.version, commit: out.commit, changes, text, mode: store.mode() });
});
