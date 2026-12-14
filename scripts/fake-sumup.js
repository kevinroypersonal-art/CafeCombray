"use strict";
// Faux SumUp pour le développement local et les tests : des ventes plausibles, déterministes, tirées de la carte
// (config.js), aux heures d'ouverture. Répond aux trois appels utilisés (me, transactions/history, sales) dans la
// forme de l'API réelle (relevée le 14/12/2026 : centimes, totaux par ligne, 10 ventes par page, pagination_token, catégories de
// la caisse = rubriques de la carte, suppléments dans le total de la ligne, quelques montants libres sans catégorie).
// Le « Latte » est encaissé 0,20 € au-dessus de la carte pour montrer l'alerte d'écart.
const fs = require("node:fs");
const path = require("node:path");
const M = require("../content-model.js");

const config = M.parse(fs.readFileSync(path.join(__dirname, "..", "config.js"), "utf8"));
const PRODUCTS = [];
config.menu.forEach(g => g.items.forEach(it => {
  const price = Number(it.price.replace(",", ".")) + (it.name === "Latte" ? 0.2 : 0);
  const weight = /espresso|latte|cappuccino/i.test(it.name) ? 6 : /formule|matcha latte|madeleine/i.test(it.name) ? 4 : 2;
  PRODUCTS.push({ name: it.name, price, weight, cat: g.title, vat: 0.1, milk: /latte|cappuccino|flat|chai|chocolat/i.test(it.name) });
}));
const TOTAL_WEIGHT = PRODUCTS.reduce((a, p) => a + p.weight, 0);

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
function seedOf(day) { return day.split("-").reduce((a, n) => a * 37 + Number(n), 7); }
function pick(r) { let x = r() * TOTAL_WEIGHT; for (const p of PRODUCTS) { x -= p.weight; if (x <= 0) return p; } return PRODUCTS[0]; }

/** Décalage Paris/UTC en minutes pour un jour (heure d'hiver / d'été). */
function offset(day) {
  const d = new Date(day + "T12:00:00Z");
  const paris = new Date(d.toLocaleString("en-US", { timeZone: "Europe/Paris" }));
  const utc = new Date(d.toLocaleString("en-US", { timeZone: "UTC" }));
  return (paris - utc) / 60000;
}

const cache = new Map();
function salesOf(day) {
  if (cache.has(day)) return cache.get(day);
  const r = rng(seedOf(day)), out = [];
  const hours = M.hoursOn(config, day);
  if (hours && day >= config.openingDate) {
    const open = +hours.open.slice(0, 2) * 60 + +hours.open.slice(3), close = +hours.close.slice(0, 2) * 60 + +hours.close.slice(3);
    const weekend = M.dayIndex(day) >= 5;
    const n = Math.round((weekend ? 120 : 85) * (0.8 + r() * 0.4));
    for (let i = 0; i < n; i++) {
      // Plus de monde le matin et vers 15-16 h.
      let minute = open + Math.floor(r() * (close - open));
      if (r() < 0.35) minute = open + Math.floor(r() * Math.min(150, close - open));
      const ts = Date.parse(day + "T00:00:00Z") + (minute - offset(day)) * 60000 + Math.floor(r() * 60000);
      const lines = [];
      const count = r() < 0.6 ? 1 : r() < 0.8 ? 2 : 3;
      for (let k = 0; k < count; k++) {
        if (r() < 0.04) { // montant libre saisi en caisse, sans catégorie
          const gross = 100 * (2 + Math.floor(r() * 8)), net = Math.round(gross / 1.1);
          lines.push({ id: "L" + k, type: "CUSTOM", name: "", quantity: 1, categories: [], price: { unit_amount: gross, total_gross_amount: gross, total_net_amount: net, total_gross_amount_final: gross, total_net_amount_final: net, taxes_final: [{ percentage: 10000 }], discounts: null } });
          continue;
        }
        const p = pick(r), qty = r() < 0.9 ? 1 : 2, extra = p.milk && r() < 0.25 ? 60 : 0; // lait végétal : + 0,60 €
        const gross = (Math.round(p.price * 100) + extra) * qty, net = Math.round(gross / (1 + p.vat));
        lines.push({ id: "L" + k, type: "CATALOG", name: p.name, quantity: qty, categories: [{ id: "c-" + p.cat, name: p.cat }],
          modifiers: extra ? [{ name: "Lait végétal", unit_amount: extra, quantity: qty }] : null,
          price: { unit_amount: Math.round(p.price * 100), total_gross_amount: gross, total_net_amount: net, total_gross_amount_final: gross, total_net_amount_final: net, taxes_final: [{ percentage: p.vat * 100000 }], discounts: null } });
      }
      const gross = lines.reduce((a, l) => a + l.price.total_gross_amount_final, 0);
      const card = r() < 0.85;
      out.push({ id: day + "-" + i, ts, created_at: new Date(ts).toISOString(), state: "CLOSED", currency: { code: "EUR", scale: 2 },
        price: { gross_amount: gross }, items: lines, total_amount: gross / 100, payment_type: card ? "POS" : "CASH",
        payments: [{ method: card ? "card" : "cash", type: "purchase", status: "SUCCESSFUL", amount: gross }] });
    }
  }
  out.sort((a, b) => a.ts - b.ts);
  cache.set(day, out);
  return out;
}

function daysBetween(fromTs, toTs) {
  const out = [];
  for (let t = fromTs - 864e5; t <= toTs + 864e5; t += 864e5) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function fakeFetch(url) {
  const u = new URL(url), p = u.pathname;
  if (p === "/v0.1/me") return json({ merchant_profile: { merchant_code: "MDEMO", doing_business_as: { business_name: "Café Combray (démo)" } } });
  if (/\/transactions\/history$/.test(p)) {
    const from = Date.parse(u.searchParams.get("oldest_time")), to = Math.min(Date.parse(u.searchParams.get("newest_time")), Date.now());
    const all = daysBetween(from, to).flatMap(salesOf).filter(s => s.ts >= from && s.ts <= to);
    const offsetN = Number(u.searchParams.get("offset") || 0), limit = Number(u.searchParams.get("limit") || 100);
    const items = all.slice(offsetN, offsetN + limit).map(s => ({ transaction_code: "T" + s.id, timestamp: s.created_at, amount: s.total_amount, refunded_amount: 0, status: "SUCCESSFUL", payment_type: s.payment_type, type: "PAYMENT" }));
    const next = offsetN + limit < all.length ? (u.searchParams.set("offset", String(offsetN + limit)), [{ rel: "next", href: "?" + u.searchParams.toString() }]) : [];
    return json({ items, links: next });
  }
  if (/\/sales$/.test(p)) {
    // De la plus récente à la plus ancienne, 10 par page, sur 400 jours.
    const page = Number(u.searchParams.get("pagination_token") || 0);
    const today = Date.now();
    const items = [];
    let skipped = 0;
    for (let d = 0; d < 400 && items.length < 10; d++) {
      const day = new Date(today - d * 864e5).toISOString().slice(0, 10);
      const list = salesOf(day).filter(s => s.ts <= today).slice().reverse();
      for (const s of list) {
        if (skipped < page * 10) { skipped++; continue; }
        items.push(s);
        if (items.length === 10) break;
      }
    }
    return json({ items, pagination_token: items.length === 10 ? String(page + 1) : null });
  }
  return json({ message: "not found" }, 404);
}

module.exports = { fakeFetch };
