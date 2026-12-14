"use strict";
// GET : les dernières publications de config.js (qui, quand, quoi).
const auth = require("../_lib/auth");
const store = require("../_lib/store");
const { send, handle, httpError } = require("../_lib/http");

module.exports = handle(async (req, res) => {
  if (!auth.session(req)) throw httpError(401, "Session expirée : reconnectez-vous.");
  if (req.method !== "GET") throw httpError(405, "Méthode non prise en charge.");
  send(res, 200, { entries: await store.journal() });
});
