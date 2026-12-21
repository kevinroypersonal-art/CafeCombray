#!/usr/bin/env node
"use strict";
// Aperçu local du site ET de l'administration (les fonctions /api/admin), sans dépendance :
//   node scripts/dev.js        puis http://localhost:4173 et http://localhost:4173/admin/
// Les publications écrivent directement config.js (pas de commit), les données de gestion vont dans .data/.
// Mot de passe local : ADMIN_PASSWORD, sinon « combray-local-dev ». Sans SUMUP_API_KEY, un faux SumUp
// (scripts/fake-sumup.js) fournit des ventes de démonstration.
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
// Accès bancaire uniquement sur demande, dans un répertoire distinct des ventes de démonstration.
const finance = process.argv.includes("--finance");
if (finance) {
  const dir = path.join(require("node:os").homedir(), ".config", "cafe-combray");
  for (const name of ["qonto.env", "sumup.env"]) {
    const file = path.join(dir,name);
    if (name !== "sumup.env" || fs.existsSync(file)) process.loadEnvFile(file);
  }
  process.env.COMBRAY_DATA_DIR = path.join(dir,"data");
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
}
const PORT = +process.env.PORT || 4173;
delete process.env.GITHUB_TOKEN; // en local, on n'écrit jamais dans le dépôt distant
if (!process.env.ADMIN_PASSWORD) process.env.ADMIN_PASSWORD = "combray-local-dev";
if (!process.env.SUMUP_API_KEY && !process.env.QONTO_LOGIN) globalThis.__sumupFetch = require("./fake-sumup.js").fakeFetch;

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml",
  ".webp": "image/webp", ".jpg": "image/jpeg", ".png": "image/png", ".txt": "text/plain; charset=utf-8", ".xml": "application/xml", ".json": "application/json" };
const API = { "/api/admin/session": "admin/session", "/api/admin/content": "admin/content", "/api/admin/journal": "admin/journal",
  "/api/admin/finance": "admin/finance",
  "/api/admin/sales": "admin/sales", "/api/admin/margins": "admin/margins" };

http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (API[url.pathname]) return require(path.join(ROOT, "api", API[url.pathname] + ".js"))(req, res);
  let file = path.normalize(path.join(ROOT, decodeURIComponent(url.pathname)));
  if (!file.startsWith(ROOT + path.sep) && file !== ROOT) { res.statusCode = 403; return res.end(); }
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
  if (/[\\/](\.|api[\\/]|scripts[\\/]|tests[\\/]|supabase[\\/])/.test(path.sep + path.relative(ROOT, file)) || !fs.existsSync(file)) { res.statusCode = 404; return res.end("Introuvable"); }
  res.setHeader("Content-Type", TYPES[path.extname(file)] || "application/octet-stream");
  res.setHeader("Cache-Control", "no-store");
  fs.createReadStream(file).pipe(res);
}).listen(PORT, finance ? "localhost" : undefined, () => console.log(`Site : http://localhost:${PORT}  ·  Administration : http://localhost:${PORT}/admin/  (mot de passe : ${process.env.ADMIN_PASSWORD === "combray-local-dev" ? "combray-local-dev" : "ADMIN_PASSWORD"}${globalThis.__sumupFetch ? ", SumUp de démonstration" : ""})`));
