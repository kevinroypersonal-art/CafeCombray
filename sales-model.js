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
  function monthEnd(month) {
    return addDays(addDays(month + "-01", 32).slice(0, 8) + "01", -1);
  }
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

  /** HT d'une ligne en centimes : donné par la caisse, sinon déduit de la TVA. */
  function lineHt(it, defaultVat) {
    var vat = it.vat != null ? it.vat : defaultVat;
    return it.ht != null ? cents(it.ht) : Math.round(cents(it.ttc) / (1 + vat));
  }

  /**
   * Ajoute les lignes d'une vente aux produits d'un jour. Lignes normalisées :
   * { name, qty, ttc (€), ht (€) ou vat (0.1), cat (catégorie caisse), base (€, prix catalogue sans suppléments) }.
   * Produit : { name, qty, ttc, ht, cat?, base?, baseQty? } ; base / baseQty = prix catalogue moyen (centimes).
   */
  function addItems(products, items, defaultVat) {
    items.forEach(function (it) {
      if (!it.name) return;
      var key = productKey(it.name);
      var p = products[key] || (products[key] = { name: it.name, qty: 0, ttc: 0, ht: 0 });
      p.qty += it.qty;
      p.ttc += cents(it.ttc);
      p.ht += lineHt(it, defaultVat);
      if (it.cat) p.cat = it.cat;
      if (it.base != null) { p.base = (p.base || 0) + cents(it.base); p.baseQty = (p.baseQty || 0) + it.qty; }
    });
    return products;
  }

  var NO_CAT = "Sans catégorie";
  function emptyDetail() { return { sales: 0, items: 0, cats: {}, combos: {}, vat: {} }; }

  /**
   * Chiffres par vente d'un jour (pour le panier et les ventes associées) : nombre de ventes, d'articles,
   * ventes contenant chaque catégorie, ventes par combinaison exacte de catégories (« A|B|C », triées : une
   * vente compte une seule fois, quel que soit le rangement des catégories en familles), et HT / TTC par taux
   * de TVA (« 10 », « 5.5 »…).
   */
  function addSale(detail, items, defaultVat) {
    var cats = {};
    detail.sales += 1;
    items.forEach(function (it) {
      detail.items += it.qty;
      cats[String(it.cat || NO_CAT).replace(/\|/g, "/")] = true;
      var rate = it.vat != null ? it.vat : (it.ht != null ? null : defaultVat);
      var k = rate == null ? "?" : String(Math.round(rate * 1000) / 10);
      var v = detail.vat[k] || (detail.vat[k] = { ht: 0, ttc: 0 });
      v.ht += lineHt(it, defaultVat); v.ttc += cents(it.ttc);
    });
    var list = Object.keys(cats).sort(), combo = list.join("|");
    list.forEach(function (c) { detail.cats[c] = (detail.cats[c] || 0) + 1; });
    detail.combos[combo] = (detail.combos[combo] || 0) + 1;
    return detail;
  }
  function mergeDetail(into, d) {
    into.sales += d.sales || 0; into.items += d.items || 0;
    ["cats", "combos"].forEach(function (f) { Object.keys(d[f] || {}).forEach(function (k) { into[f][k] = (into[f][k] || 0) + d[f][k]; }); });
    Object.keys(d.vat || {}).forEach(function (k) { var v = into.vat[k] || (into.vat[k] = { ht: 0, ttc: 0 }); v.ht += d.vat[k].ht; v.ttc += d.vat[k].ttc; });
    return into;
  }

  /* ── Synthèse d'une période (côté administration) ── */

  function summarize(days, from, to) {
    var s = { from: from, to: to, ca: 0, refunds: 0, tickets: 0, openDays: 0, byDay: [], byHour: [], grid: [], types: {}, products: {}, productDays: 0, missingDays: 0,
      detail: emptyDetail(), detailDays: 0, byWeekday: [] };
    for (var wi = 0; wi < 7; wi++) s.byWeekday.push({ days: 0, ca: 0, tickets: 0 });
    for (var i = 0; i < 24; i++) s.byHour.push([0, 0]);
    for (var w = 0; w < 7; w++) { s.grid.push([]); for (var k = 0; k < 24; k++) s.grid[w].push(0); }
    for (var day = from; day <= to; day = addDays(day, 1)) {
      var d = days[day];
      s.byDay.push({ day: day, ca: d ? d.ca : 0, tickets: d ? d.tickets : 0 });
      if (!d) { s.missingDays++; continue; }
      s.ca += d.ca; s.refunds += d.refunds; s.tickets += d.tickets;
      // Jours ouverts (au moins un ticket) : base des moyennes par jour de semaine et de l'affluence.
      if (d.tickets) { s.openDays++; var bw = s.byWeekday[weekday(day)]; bw.days++; bw.ca += d.ca; bw.tickets += d.tickets; }
      if (d.detail) { s.detailDays++; mergeDetail(s.detail, d.detail); }
      Object.keys(d.hours).forEach(function (h) {
        s.byHour[h][0] += d.hours[h][0]; s.byHour[h][1] += d.hours[h][1];
        s.grid[weekday(day)][h] += d.hours[h][1];
      });
      Object.keys(d.types).forEach(function (t) { s.types[t] = (s.types[t] || 0) + d.types[t]; });
      if (d.products) {
        s.productDays++;
        Object.keys(d.products).forEach(function (key) {
          var p = d.products[key], q = s.products[key] || (s.products[key] = { key: key, name: p.name, qty: 0, ttc: 0, ht: 0, base: 0, baseQty: 0 });
          q.qty += p.qty; q.ttc += p.ttc; q.ht += p.ht;
          if (p.cat) q.cat = p.cat;
          if (p.baseQty) { q.base += p.base; q.baseQty += p.baseQty; }
        });
      }
    }
    // Affluence moyenne : tickets par créneau, divisés par le nombre de ces jours de semaine où le café a ouvert.
    s.grid = s.grid.map(function (row, wd) { var n = s.byWeekday[wd].days; return row.map(function (x) { return n ? x / n : 0; }); });
    s.basket = s.tickets ? Math.round(s.ca / s.tickets) : 0;
    s.productList = Object.keys(s.products).map(function (k) { return s.products[k]; }).sort(function (a, b) { return b.ttc - a.ttc; });
    s.productTtc = 0; s.productHt = 0; s.customTtc = 0;
    s.productList.forEach(function (p) { s.productTtc += p.ttc; s.productHt += p.ht; if (p.cat === "Montant libre") s.customTtc += p.ttc; });
    return s;
  }

  /**
   * CA HT d'une synthèse : l'encaissé (net des remboursements) × la part HT des ventes lues (mélange des taux
   * de TVA). Juste même si le détail ne couvre qu'une partie des jours. null si aucune vente détaillée.
   */
  function caHt(s, amount) {
    var v = s.detail.vat, ht = 0, ttc = 0;
    Object.keys(v).forEach(function (k) { ht += v[k].ht; ttc += v[k].ttc; });
    if (!ttc) { ht = s.productHt; ttc = s.productTtc; }
    if (amount == null) amount = s.ca;
    return ttc ? Math.round(amount * ht / ttc) : amount === 0 ? 0 : null; // rien d'encaissé : 0 € HT, sans estimation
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
      var byId = {}, total = Number(entry.batchExtra || 0);
      if (!Number.isFinite(total) || total < 0) return null;
      (ingredients || []).forEach(function (i) { byId[i.id] = i; });
      for (var i = 0; i < entry.recipe.length; i++) {
        var line = entry.recipe[i], price = unitPrice(byId[line.ing]);
        if (price == null || !(line.qty > 0)) return null;
        total += price * line.qty;
      }
      var portions = entry.portions == null ? 1 : Number(entry.portions);
      return Number.isSafeInteger(portions) && portions > 0 ? total / portions : null;
    }
    return entry.cost != null && entry.cost !== "" && isFinite(entry.cost) ? Number(entry.cost) : null;
  }

  // La caisse regroupe les pâtisseries. Pondérer les recettes sans créer de ventes.
  // Une fiche renseignée directement pour la touche de caisse reste prioritaire.
  function recipeParts(m, key) {
    var products = m.products || {}, direct = products[key];
    if (key !== "patisserie" || m.pastryMix == null ||
        (direct && (direct.recipe && direct.recipe.length || direct.cost != null && direct.cost !== ""))) {
      return [{ entry: direct, share: 1, key: key }];
    }
    var share = m.pastryMix / 100;
    return [{ key: "cookie chocolat", share: share }, { key: "cinnamon roll", share: 1 - share }]
      .filter(function (p) { return p.share > 0; })
      .map(function (p) { return { entry: products[p.key], key: p.key, share: p.share }; });
  }

  /**
   * Lignes de marge par produit vendu : prix moyen, coût, marge unitaire HT, coût matière (% du prix HT),
   * marge totale sur la période. Les produits sans coût ont `cost: null`.
   */
  function marginRows(productList, margins) {
    var m = margins || {}, entries = m.products || {};
    return productList.map(function (p) {
      var parts = recipeParts(m, p.key);
      var cost = parts.reduce(function (sum, part) {
        var amount = costOf(part.entry, m.ingredients);
        return amount == null || sum == null ? null : sum + amount * part.share;
      }, 0);
      var ref = entries[p.key] && entries[p.key].estimate;
      var unitHt = p.qty ? p.ht / p.qty / 100 : ref ? ref.ht : 0;
      var row = { key: p.key, name: p.name, cat: p.cat || null, qty: p.qty, ttc: p.ttc, ht: p.ht, unitTtc: p.qty ? p.ttc / p.qty / 100 : ref ? ref.ttc : 0, unitHt: unitHt, cost: cost,
        unitBase: p.baseQty ? p.base / p.baseQty / 100 : null };
      if (ref && !p.qty) row.estimatedPrice = true;
      if (parts[0].key !== p.key) row.estimatedMix = true;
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

  /**
   * Familles de pilotage. Chaque catégorie de la caisse est rangée dans une famille (choix enregistré dans
   * « marges », sinon deviné d'après son nom). Repères de coût (part du prix HT) : [bon, correct], au-delà élevé.
   * Livres : coût d'achat d'un livre, la remise libraire laisse en général 30 à 36 % de marge.
   */
  var FAMILIES = [
    { id: "boissons", label: "Boissons", cost: [0.22, 0.30] },
    { id: "cuisine", label: "Pâtisserie & cuisine", cost: [0.30, 0.38] },
    { id: "formules", label: "Formules", cost: [0.28, 0.35] },
    { id: "livres", label: "Livres", cost: [0.67, 0.72] },
    { id: "autre", label: "Autre", cost: [0.25, 0.35] }
  ];
  var FAMILY = {}; FAMILIES.forEach(function (f) { FAMILY[f.id] = f; });
  // Mots entiers seulement (« gâteau » ne contient pas « eau ») ; dans le doute « autre », signalé « à ranger ».
  var GUESS = [
    ["livres", /(^| )(livres?|librairie|books?|romans?|poches?|bd)( |$)/],
    ["formules", /(^| )(formules?|menus?|brunch)( |$)/],
    ["cuisine", /(^| )(patisseries?|viennoiseries?|granola|sales?|sucres?|gateaux?|cookies?|cakes?|tartes?|sandwichs?|cuisine|food|desserts?|snacks?|salades?|plats?)( |$)/],
    ["boissons", /(^| )(cafes?|thes?|matcha|chocolats?|boissons?|jus|lattes?|chai|limonades?|sodas?|eaux?|infusions?|smoothies?)( |$)/]
  ];
  function guessFamily(cat) {
    var k = productKey(cat);
    for (var i = 0; i < GUESS.length; i++) if (GUESS[i][1].test(k)) return GUESS[i][0];
    return "autre";
  }
  /** Famille d'une catégorie de caisse (`families` : choix enregistrés). */
  function familyOf(cat, families) {
    var f = families && cat && families[cat];
    return FAMILY[f] ? f : guessFamily(cat);
  }

  /** Niveau du coût (part du prix HT) selon la famille : good, ok, high. */
  function foodCostLevel(r, family) {
    if (r == null) return null;
    var t = (FAMILY[family] || FAMILY.autre).cost;
    return r <= t[0] ? "good" : r <= t[1] ? "ok" : "high";
  }

  /** Synthèse par famille des lignes de marge (qui portent `cat`). */
  function familyRows(rows, families) {
    var by = {};
    rows.forEach(function (r) {
      var id = familyOf(r.cat, families), f = by[id] || (by[id] = { id: id, label: FAMILY[id].label, qty: 0, ttc: 0, ht: 0, coveredHt: 0, margin: 0, missing: 0 });
      f.qty += r.qty; f.ttc += r.ttc; f.ht += r.ht;
      if (r.cost != null) { f.coveredHt += r.ht; f.margin += r.margin; } else if (r.qty) f.missing++;
    });
    return FAMILIES.map(function (f) { return by[f.id]; }).filter(Boolean).map(function (f) {
      f.rate = f.coveredHt ? f.margin / f.coveredHt : null; f.coverage = f.ht ? f.coveredHt / f.ht : 0; return f;
    });
  }

  /** Ventes contenant toutes les familles demandées (exact : d'après les combinaisons de catégories de chaque vente). */
  function salesWithAll(detail, families, fams) {
    var n = 0;
    Object.keys(detail.combos || {}).forEach(function (k) {
      var has = {};
      k.split("|").forEach(function (c) { has[familyOf(c, families)] = true; });
      if (fams.every(function (f) { return has[f]; })) n += detail.combos[k];
    });
    return n;
  }
  function attach(detail, families, a, b) { return salesWithAll(detail, families, [a, b]); }
  function salesWith(detail, families, fam) { return salesWithAll(detail, families, [fam]); }

  // Le budget de base exclut le salaire de la gérante et le remboursement du capital.
  function budgetAmount(value) {
    if (value == null || value === "") return null;
    var n = Number(String(value).replace(",", "."));
    return n >= 0 && n < 1e7 ? Math.round(n * 100) / 100 : null;
  }

  /** Trois objectifs mensuels de CA HT en centimes. Une hypothèse absente suspend les seuils qui en dépendent. */
  function breakEvenTargets(m, totals) {
    var fixed = budgetAmount(m.fixedMonthly), capital = budgetAmount(m.capital), salary = budgetAmount(m.managerMonthly);
    if (m.fixedPartial || m.fixedProvisional || !(fixed > 0)) return null;
    if (!(totals.rate > 0 && totals.coverage >= 0.6)) return [null, null, null];
    function target(amount) { return Math.round(amount * 100 / totals.rate); }
    return [target(fixed), capital == null ? null : target(fixed + capital / 60),
      capital == null || salary == null ? null : target(fixed + capital / 60 + salary)];
  }

  /** Cumul du mois au même taux de TVA moyen que Ventes. Projection dès demain, sans recompter aujourd’hui. */
  function monthlyProgress(days, month, today, targets, isOpen) {
    var first = month + "-01", end = monthEnd(month);
    var last = end < today ? end : today, sales = summarize(days, first, last);
    if (sales.missingDays || caHt(sales) == null) return null;
    var sum = 0, average = null;
    var points = sales.byDay.map(function (d) {
      sum += d.ca;
      return { day: d.day, value: caHt(sales, sum), projected: false };
    });
    var actual = caHt(sales);
    if (today < end) {
      var week = summarize(days, addDays(today, -7), addDays(today, -1));
      var count = week.byDay.filter(function (d) { return d.tickets || isOpen(d.day); }).length;
      var ht = caHt(week);
      if (!week.missingDays && count && ht != null) {
        average = ht / count;
        var openDays = 0;
        for (var day = addDays(today, 1); day <= end; day = addDays(day, 1)) {
          if (isOpen(day)) openDays++;
          points.push({ day: day, value: actual + Math.round(average * openDays), projected: true });
        }
      }
    }
    var crossings = (targets || []).map(function (target) {
      return target == null ? null : points.find(function (p) { return p.value >= target; }) || null;
    });
    return { points: points, crossings: crossings, actual: actual, average: average, last: last, end: end };
  }

  /** Contrôle et normalise marges.json. */
  function validateMargins(input) {
    var errors = [], m = input && typeof input === "object" ? input : {};
    var vat = Number(m.vat);
    function amount(key, label) {
      var value = budgetAmount(m[key]);
      if (value == null && m[key] != null && m[key] !== "") errors.push(label + " · montant invalide");
      return value;
    }
    var fixed = amount("fixedMonthly", "Charges fixes mensuelles");
    var capital = amount("capital", "Capital à rembourser"), salary = amount("managerMonthly", "Coût mensuel de la gérante");
    var families = {};
    Object.keys(m.families && typeof m.families === "object" ? m.families : {}).slice(0, 100).forEach(function (c) {
      if (FAMILY[m.families[c]]) families[String(c).slice(0, 80)] = m.families[c];
    });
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
      if (cost == null && !recipe.length && !e.estimate) return;
      products[key] = { name: String(e.name || k).slice(0, 80), cost: cost != null ? Math.round(cost * 10000) / 10000 : null, recipe: recipe };
      if (e.estimate) {
        var ht = e.estimate.ht, ttc = e.estimate.ttc;
        if (!(Number.isFinite(ht) && Number.isFinite(ttc) && ht > 0 && ht <= ttc && ttc < 1000))
          errors.push("Prix de référence invalide pour « " + key + " »");
        else products[key].estimate = { ht: ht, ttc: ttc, source: String(e.estimate.source || "").slice(0, 80) };
      }
      if (recipe.length && e.batchExtra != null) {
        var extra = Number(e.batchExtra);
        if (!(extra >= 0 && extra < 1000)) errors.push("Supplément par préparation invalide pour « " + key + " »");
        else products[key].batchExtra = Math.round(extra * 100) / 100;
      }
      if (recipe.length && e.portions != null) {
        var portions = Number(e.portions);
        if (!Number.isSafeInteger(portions) || portions < 1) errors.push("Nombre de portions invalide pour « " + (e.name || k) + " »");
        else if (portions > 1) products[key].portions = portions;
      }
    });
    var margins = { vat: vat, fixedMonthly: fixed, families: families, ingredients: ingredients, products: products };
    if (capital != null) margins.capital = capital;
    if (salary != null) margins.managerMonthly = salary;
    if (m.pastryMix != null) {
      if (Number.isInteger(m.pastryMix) && m.pastryMix >= 0 && m.pastryMix <= 100) margins.pastryMix = m.pastryMix;
      else errors.push("Part de cookies entre 0 et 100 % attendue");
    }
    if (m.fixedProvisional === true) margins.fixedProvisional = true;
    if (m.fixedPartial === true || margins.fixedProvisional) margins.fixedPartial = true;
    return { ok: !errors.length, errors: errors, margins: margins };
  }

  return {
    parisSlot: parisSlot, addDays: addDays, daysBetween: daysBetween, weekday: weekday, monthsOf: monthsOf, monthEnd: monthEnd,
    productKey: productKey, cents: cents, emptyDay: emptyDay, paymentDays: paymentDays, addItems: addItems,
    emptyDetail: emptyDetail, addSale: addSale, mergeDetail: mergeDetail, NO_CAT: NO_CAT,
    FAMILIES: FAMILIES, FAMILY: FAMILY, guessFamily: guessFamily, familyOf: familyOf, familyRows: familyRows, attach: attach, salesWith: salesWith,
    caHt: caHt, breakEvenTargets: breakEvenTargets, monthlyProgress: monthlyProgress,
    summarize: summarize, previous: previous, delta: delta, UNITS: UNITS, unitPrice: unitPrice, costOf: costOf,
    recipeParts: recipeParts, marginRows: marginRows, marginTotals: marginTotals, foodCostLevel: foodCostLevel, validateMargins: validateMargins
  };
});
