"use strict";
// Appelé chaque nuit par Vercel Cron (vercel.json) avec « Authorization: Bearer CRON_SECRET » : synchronise SumUp
// jusqu'au bout, dans la limite de la durée de la fonction.
const crypto = require("node:crypto");
const sync = require("../_lib/sync");
const sumup = require("../_lib/sumup");
const { send, handle, httpError } = require("../_lib/http");

module.exports = handle(async (req, res) => {
  const secret = process.env.CRON_SECRET || "";
  const given = Buffer.from(req.headers.authorization || "");
  const expected = Buffer.from("Bearer " + secret);
  if (secret.length < 16 || given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) throw httpError(401, "Non autorisé.");
  if (!sumup.configured()) return send(res, 200, { skipped: "SUMUP_API_KEY absente" });
  const end = Date.now() + 240000;
  let out = { done: false }, rounds = 0;
  while (!out.done && Date.now() < end - 45000 && rounds++ < 20) out = await sync.runSync({ budgetMs: 40000 });
  send(res, 200, { ...out, rounds });
});

