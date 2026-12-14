/*
 * Ventes et marges : calculs purs, partagés par l'API (agrégation des données SumUp) et l'administration
 * (synthèse d'une période, marges). Montants en centimes, jours et heures à Paris. Aucune dépendance.
 * Ce fichier ne contient aucune donnée : les chiffres vivent dans le dépôt de données privé.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.CombraySales = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var FMT = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23"
  });
  /** { day: "AAAA-MM-JJ", hour: 0-23 } à Paris. */
  function parisSlot(ts) {
    var p = {};
    FMT.formatToParts(new Date(ts)).forEach(function (x) { p[x.type] = x.value; });
    return { day: p.year + "-" + p.month + "-" + p.day, hour: parseInt(p.hour, 10) };
  }
  function toUTC(iso) { var p = iso.split("-"); return Date.UTC(+p[0], +p[1] - 1, +p[2]); }
  function addDays(iso, n) { return new Date(toUTC(iso) + n * 864e5).toISOString().slice(0, 10); }
  function daysBetween(a, b) { return Math.round((toUTC(b) - toUTC(a)) / 864e5); }
  function weekday(iso) { return (new Date(toUTC(iso)).getUTCDay() + 6) % 7; }
  function monthsOf(from, to) {
    var out = [], m = from.slice(0, 7);
    while (m <= to.slice(0, 7)) {
      out.push(m);
      var y = +m.slice(0, 4), mo = +m.slice(5, 7) + 1;
      m = mo > 12 ? (y + 1) + "-01" : y + "-" + (mo < 10 ? "0" : "") + mo;
    }
    return out;
  }

  /** Clé de rapprochement d'un nom de produit (caisse ↔ carte ↔ coûts) : minuscules, sans accents ni ponctuation. */
  function productKey(name) {
    return String(name || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
      .replace(/&/g, " et ").replace(/[^a-z0-9]+/g, " ").trim();
  }
  function cents(euros) { return Math.round((Number(euros) || 0) * 100); }

  /* ── Agrégation (côté serveur, à la synchronisation) ── */

  function emptyDay() { return { ca: 0, refunds: 0, tickets: 0, hours: {}, types: {} }; }

  /**
   * Remplace les chiffres d'encaissement des jours couverts par `payments` (déjà normalisés :
   * { ts, amount (€), refunded (€), status, type }). Les produits des jours sont conservés.
   */
  function paymentDays(payments) {
    var days = {};
    payments.forEach(function (p) {
      if (p.status !== "SUCCESSFUL" && p.status !== "PAID") return;
      var slot = parisSlot(p.ts), d = days[slot.day] || (days[slot.day] = emptyDay());
      var amount = cents(p.amount), refunded = cents(p.refunded);
      d.ca += amount - refunded;
      d.refunds += refunded;
      d.tickets += 1;
      var h = d.hours[slot.hour] || (d.hours[slot.hour] = [0, 0]);
      h[0] += amount - refunded; h[1] += 1;
      var t = p.type || "AUTRE";
      d.types[t] = (d.types[t] || 0) + amount - refunded;
    });
    return days;
  }

  /** Ajoute les lignes d'une vente (items normalisés : { name, qty, ttc (€), ht (€) ou vat (0.1) }) aux produits d'un jour. */
  function addItems(products, items, defaultVat) {
    items.forEach(function (it) {
      if (!it.name) return;
      var key = productKey(it.name);
      var p = products[key] || (products[key] = { name: it.name, qty: 0, ttc: 0, ht: 0 });
      var vat = it.vat != null ? it.vat : defaultVat;
      var ttc = cents(it.ttc);
      p.qty += it.qty;
      p.ttc += ttc;
      p.ht += it.ht != null ? cents(it.ht) : Math.round(ttc / (1 + vat));
    });
    return products;
  }

  /* ── Synthèse d'une période (côté administration) ── */

  function summarize(days, from, to) {
    var s = { from: from, to: to, ca: 0, refunds: 0, tickets: 0, openDays: 0, byDay: [], byHour: [], grid: [], types: {}, products: {}, productDays: 0, missingDays: 0 };
    for (var i = 0; i < 24; i++) s.byHour.push([0, 0]);
    for (var w = 0; w < 7; w++) { s.grid.push([]); for (var k = 0; k < 24; k++) s.grid[w].push(0); }
    var weekdays = [0, 0, 0, 0, 0, 0, 0];
    for (var day = from; day <= to; day = addDays(day, 1)) {
      var d = days[day];
      weekdays[weekday(day)]++;
      s.byDay.push({ day: day, ca: d ? d.ca : 0, tickets: d ? d.tickets : 0 });
      if (!d) { s.missingDays++; continue; }
      s.ca += d.ca; s.refunds += d.refunds; s.tickets += d.tickets;
      if (d.tickets) s.openDays++;
      Object.keys(d.hours).forEach(function (h) {
        s.byHour[h][0] += d.hours[h][0]; s.byHour[h][1] += d.hours[h][1];
        s.grid[weekday(day)][h] += d.hours[h][1];
      });
      Object.keys(d.types).forEach(function (t) { s.types[t] = (s.types[t] || 0) + d.types[t]; });
      if (d.products) {
        s.productDays++;
        Object.keys(d.products).forEach(function (key) {
          var p = d.products[key], q = s.products[key] || (s.products[key] = { key: key, name: p.name, qty: 0, ttc: 0, ht: 0 });
          q.qty += p.qty; q.ttc += p.ttc; q.ht += p.ht;
        });
      }
    }
    // Affluence moyenne : tickets par créneau, divisés par le nombre de ce jour de semaine dans la période.
    s.grid = s.grid.map(function (row, wd) { return row.map(function (n) { return weekdays[wd] ? n / weekdays[wd] : 0; }); });
    s.basket = s.tickets ? Math.round(s.ca / s.tickets) : 0;
    s.productList = Object.keys(s.products).map(function (k) { return s.products[k]; }).sort(function (a, b) { return b.ttc - a.ttc; });
    return s;
  }

  /** Période précédente de même longueur. */
  function previous(from, to) {
    var n = daysBetween(from, to) + 1;
    return { from: addDays(from, -n), to: addDays(from, -1) };
  }
  function delta(now, before) { return before ? (now - before) / before : null; }

  /* ── Marges ── */

  var UNITS = { g: { base: "kg", factor: 1000 }, ml: { base: "L", factor: 1000 }, piece: { base: "pièce", factor: 1 } };

  /** Prix HT d'une unité de base (1 g, 1 ml, 1 pièce) d'un ingrédient. */
  function unitPrice(ing) { return ing && ing.packQty > 0 ? ing.packPrice / ing.packQty : null; }

  /** Coût HT d'un produit en euros : recette (ingrédients) si renseignée, sinon coût saisi ; null si inconnu. */
  function costOf(entry, ingredients) {
    if (!entry) return null;
    if (entry.recipe && entry.recipe.length) {
      var byId = {}, total = 0;
      (ingredients || []).forEach(function (i) { byId[i.id] = i; });
      for (var i = 0; i < entry.recipe.length; i++) {
        var line = entry.recipe[i], price = unitPrice(byId[line.ing]);
        if (price == null || !(line.qty > 0)) return null;
        total += price * line.qty;
      }
      return total;
    }
    return entry.cost != null && entry.cost !== "" && isFinite(entry.cost) ? Number(entry.cost) : null;
  }

  /**
   * Lignes de marge par produit vendu : prix moyen, coût, marge unitaire HT, coût matière (% du prix HT),
   * marge totale sur la période. Les produits sans coût ont `cost: null`.
   */
  function marginRows(productList, margins) {
    var m = margins || {}, entries = m.products || {};
    return productList.map(function (p) {
      var cost = costOf(entries[p.key], m.ingredients);
      var unitHt = p.qty ? p.ht / p.qty / 100 : 0;
      var row = { key: p.key, name: p.name, qty: p.qty, ttc: p.ttc, ht: p.ht, unitTtc: p.qty ? p.ttc / p.qty / 100 : 0, unitHt: unitHt, cost: cost };
      if (cost != null) {
        row.unitMargin = unitHt - cost;
        row.foodCost = unitHt ? cost / unitHt : null;
        row.margin = Math.round(p.ht - cost * 100 * p.qty);
      }
      return row;
    });
  }

  /** Marge brute de la période sur les produits dont le coût est connu, et la part du CA HT qu'ils représentent. */
  function marginTotals(rows) {
    var ht = 0, coveredHt = 0, margin = 0, missing = 0;
    rows.forEach(function (r) {
      ht += r.ht;
      if (r.cost != null) { coveredHt += r.ht; margin += r.margin; } else missing++;
    });
    return { ht: ht, coveredHt: coveredHt, margin: margin, rate: coveredHt ? margin / coveredHt : null, coverage: ht ? coveredHt / ht : 0, missing: missing };
  }

  /** Coût matière : ≤ 25 % bon, ≤ 35 % correct, au-delà à surveiller (repères usuels en café). */
  function foodCostLevel(r) { return r == null ? null : r <= 0.25 ? "good" : r <= 0.35 ? "ok" : "high"; }

  /** Contrôle et normalise marges.json. */
  function validateMargins(input) {
    var errors = [], m = input && typeof input === "object" ? input : {};
    var vat = Number(m.vat);
    if (!(vat >= 0 && vat <= 30)) { errors.push("TVA par défaut : entre 0 et 30 %"); vat = 10; }
    var ids = {};
    var ingredients = (Array.isArray(m.ingredients) ? m.ingredients : []).slice(0, 300).map(function (i, n) {
      i = i || {};
      var name = String(i.name || "").trim().slice(0, 60), where = "Ingrédient " + (n + 1) + (name ? " (" + name + ")" : "");
      if (!name) errors.push(where + " : nom obligatoire");
      var id = String(i.id || "").replace(/[^a-z0-9-]/gi, "").slice(0, 40) || "i" + n;
      if (ids[id]) id = id + "-" + n;
      ids[id] = true;
      var unit = UNITS[i.packUnit] ? i.packUnit : "g";
      var packQty = Number(i.packQty), packPrice = Number(i.packPrice);
      if (!(packQty > 0)) errors.push(where + " : quantité achetée invalide");
      if (!(packPrice >= 0)) errors.push(where + " : prix invalide");
      return { id: id, name: name, packQty: packQty > 0 ? packQty : 0, packUnit: unit, packPrice: packPrice >= 0 ? Math.round(packPrice * 100) / 100 : 0 };
    });
    var products = {};
    Object.keys(m.products && typeof m.products === "object" ? m.products : {}).slice(0, 500).forEach(function (k) {
      var e = m.products[k] || {}, key = productKey(e.name || k);
      if (!key) return;
      var cost = e.cost === "" || e.cost == null ? null : Number(String(e.cost).replace(",", "."));
      if (cost != null && !(cost >= 0 && cost < 1000)) { errors.push("Coût de « " + (e.name || k) + " » invalide"); cost = null; }
      var recipe = (Array.isArray(e.recipe) ? e.recipe : []).slice(0, 30).filter(function (l) { return l && ids[l.ing]; }).map(function (l) {
        var q = Number(String(l.qty).replace(",", "."));
        if (!(q > 0)) errors.push("Recette de « " + (e.name || k) + " » : quantité invalide");
        return { ing: l.ing, qty: q > 0 ? q : 0 };
      });
      if (cost == null && !recipe.length) return;
      products[key] = { name: String(e.name || k).slice(0, 80), cost: cost != null ? Math.round(cost * 10000) / 10000 : null, recipe: recipe };
    });
    return { ok: !errors.length, errors: errors, margins: { vat: vat, ingredients: ingredients, products: products } };
  }

  return {
    parisSlot: parisSlot, addDays: addDays, daysBetween: daysBetween, weekday: weekday, monthsOf: monthsOf,
    productKey: productKey, cents: cents, emptyDay: emptyDay, paymentDays: paymentDays, addItems: addItems,
    summarize: summarize, previous: previous, delta: delta, UNITS: UNITS, unitPrice: unitPrice, costOf: costOf,
    marginRows: marginRows, marginTotals: marginTotals, foodCostLevel: foodCostLevel, validateMargins: validateMargins
  };
});
