"use strict";
const auth = require("../_lib/auth");
const direction = require("../_lib/direction");
const finance = require("../_lib/finance");
const { send, readJson, sameOrigin, httpError } = require("../_lib/http");

module.exports = async function handler(req,res) {
  try {
    if (!auth.session(req)) throw httpError(401,"Session expirée.");
    if (req.method !== "GET" && !sameOrigin(req)) throw httpError(403,"Requête refusée.");
    if (req.method === "DELETE") return send(res,200,{ locked:true },{ "Set-Cookie":direction.header(req,0) });
    if (!["GET","POST","PUT"].includes(req.method)) throw httpError(405,"Méthode refusée.");
    const body = req.method === "GET" ? {} : await readJson(req);
    let expires = direction.expiry(req);
    if (req.method === "POST" && body.action === "unlock") {
      expires = await direction.unlock(req,body);
      res.setHeader("Set-Cookie",direction.header(req,expires));
    }
    if (!expires) {
      if (req.method !== "GET") throw httpError(403,"Accès direction requis.");
      return send(res,200,{ locked:true, configured:!!direction.configured() });
    }
    if (req.method === "POST" && body.action === "sync") await finance.sync();
    const data = await finance.dashboard(req.method === "PUT" ? body : null);
    if (expires <= Date.now()) throw httpError(403,"Accès direction expiré.");
    send(res,200,{ ...data, expires });
  } catch (e) {
    if (e.expose && e.status < 500) return send(res,e.status,{error:e.message});
    send(res,503,{ error:"Finances momentanément indisponibles." });
  }
};
