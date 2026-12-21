"use strict";
// Données privées de gestion. Production : Supabase (tables sales_days et admin_docs, migration dans
// supabase/migrations), lues et écrites par le serveur seul avec la clé service_role. Local (sans Supabase, hors
// Vercel) : le dossier .data/. Les documents sont versionnés : écrire depuis une version périmée renvoie 409.
const fs = require("node:fs");
const path = require("node:path");
const { httpError } = require("./http");

const LOCAL_DIR = process.env.COMBRAY_DATA_DIR || path.join(__dirname, "..", "..", ".data");
const conflict = () => httpError(409, "Ces données ont été modifiées entre-temps. Rechargez la page.", { conflict: true });

function mode() {
  if (process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) return "supabase";
  if (process.env.VERCEL) throw httpError(503, "Données de gestion non configurées : renseignez SUPABASE_URL et SUPABASE_SERVICE_ROLE_KEY sur Vercel.");
  return "local";
}

async function rest(pathname, init = {}) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const res = await fetch(process.env.SUPABASE_URL.replace(/\/$/, "") + "/rest/v1/" + pathname, {
    ...init,
    headers: { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json", Accept: "application/json", ...init.headers },
  });
  const text = await res.text();
  const body = text ? JSON.parse(text) : null;
  if (res.status === 409) throw conflict();
  if (!res.ok) throw Object.assign(new Error("Supabase " + res.status + " : " + (body?.message || text).slice(0, 200)), { status: 502 });
  return body;
}

/* ── Local ── */
function localRead(name) { const p = path.join(LOCAL_DIR, name); return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : null; }
function localWrite(name, data) { fs.mkdirSync(LOCAL_DIR, { recursive: true }); fs.writeFileSync(path.join(LOCAL_DIR, name), JSON.stringify(data, null, 1), { mode: 0o600 }); }

/* ── Jours de ventes ── */

/** { "AAAA-MM-JJ": { ca, refunds, tickets, hours, types, products, detail } } entre deux jours inclus. */
async function getDays(from, to) {
  if (mode() === "supabase") {
    const rows = await rest("sales_days?select=day,ca,refunds,tickets,hours,types,products,detail&day=gte." + from + "&day=lte." + to + "&order=day", { headers: { Range: "0-999" } });
    const out = {};
    rows.forEach(r => { out[r.day] = { ca: r.ca, refunds: r.refunds, tickets: r.tickets, hours: r.hours, types: r.types, ...(r.products ? { products: r.products } : {}), ...(r.detail ? { detail: r.detail } : {}) }; });
    return out;
  }
  const all = localRead("days.json") || {}, out = {};
  Object.keys(all).forEach(d => { if (d >= from && d <= to) out[d] = all[d]; });
  return out;
}

/** Écrit, pour chaque jour, seulement les colonnes données (les autres sont gardées). Toutes les lignes ont les mêmes colonnes. */
async function saveDays(rows) {
  if (!rows.length) return;
  if (mode() === "supabase") {
    for (let i = 0; i < rows.length; i += 200) {
      await rest("sales_days?on_conflict=day", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(rows.slice(i, i + 200)) });
    }
    return;
  }
  const all = localRead("days.json") || {};
  rows.forEach(r => { const { day, ...cols } = r; all[day] = { ca: 0, refunds: 0, tickets: 0, hours: {}, types: {}, ...all[day], ...cols }; });
  localWrite("days.json", all);
}

/* ── Documents versionnés ── */

async function getDoc(id) {
  if (mode() === "supabase") {
    const rows = await rest("admin_docs?select=data,version&id=eq." + encodeURIComponent(id));
    return rows.length ? { data: rows[0].data, version: rows[0].version } : { data: null, version: null };
  }
  const doc = localRead("doc-" + id + ".json");
  return doc ? { data: doc.data, version: doc.version } : { data: null, version: null };
}

/** Écrit si la version est toujours `version` (null : le document ne doit pas exister) ; renvoie la nouvelle version. */
async function putDoc(id, data, version, author) {
  if (mode() === "supabase") {
    if (version == null) {
      await rest("admin_docs", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ id, data, version: 1, updated_by: author || null }) });
      return 1;
    }
    const rows = await rest("admin_docs?id=eq." + encodeURIComponent(id) + "&version=eq." + Number(version), {
      method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ data, version: Number(version) + 1, updated_by: author || null }),
    });
    if (!rows.length) throw conflict();
    return rows[0].version;
  }
  const current = localRead("doc-" + id + ".json");
  if ((current ? current.version : null) !== version) throw conflict();
  const next = (version || 0) + 1;
  localWrite("doc-" + id + ".json", { data, version: next, updated_by: author || null });
  return next;
}

module.exports = { mode, getDays, saveDays, getDoc, putDoc };
