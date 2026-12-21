"use strict";
const auth = require("../_lib/auth");
const finance = require("../_lib/finance");
const { send, readJson, sameOrigin, httpError } = require("../_lib/http");

module.exports = async function handler(req,res) {
  try {
    const user = auth.session(req);
    if (!user) throw httpError(401,"Session expirée.");
    if (req.method !== "GET" && !sameOrigin(req)) throw httpError(403,"Requête refusée.");
    if (!["GET","POST","PUT"].includes(req.method)) throw httpError(405,"Méthode refusée.");
    const body = req.method === "GET" ? {} : await readJson(req);
    if (req.method === "POST") {
      if (body.action !== "sync") throw httpError(400,"Action inconnue.");
      await finance.sync();
    }
    const data = await finance.dashboard(req.method === "PUT" ? body : null,user.name);
    send(res,200,data);
  } catch (e) {
    if (e.expose && e.status < 500) return send(res,e.status,{error:e.message});
    send(res,503,{ error:"Finances momentanément indisponibles." });
  }
};
