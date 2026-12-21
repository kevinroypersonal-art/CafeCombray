/*
 * Gestion : ventes (SumUp), marges par produit et ingrédients. Se branche sur l'administration (admin.js) :
 * onglets, statistique « Ventes aujourd'hui » et points « À faire » de l'Accueil.
 * Les chiffres viennent de /api/admin/sales (Supabase, alimenté par la synchronisation SumUp) ;
 * les coûts et recettes de /api/admin/margins. Rien de tout cela n'est public.
 */
(function () {
  "use strict";

  var A = window.CombrayAdmin, SM = window.CombraySales, CM = window.CombrayModel;
  if (!A || !SM) return;
  var h = A.h, button = A.button, head = A.head;

  var G = {
    status: null, statusError: null,
    days: {}, have: null,               // jours chargés et intervalle couvert { from, to }
    loading: false, error: null,
    syncing: false, syncText: null,
    margins: null, marginsVersion: null, marginsSaved: null, marginsError: null, saving: false, saveErrors: null,
    panels: {}, breakEvenMonth: null,
    period: "7j", open: {}              // lignes de recette dépliées (Marges)
  };

  var TYPE_LABELS = { POS: "Carte (terminal)", CASH: "Espèces", ECOM: "En ligne", MOTO: "Téléphone", AUTRE: "Autre" };
  var UNIT_LABELS = { g: "g", ml: "ml", piece: "pièce" };
  var BASIS_DAYS = 30; // période de référence des marges

  /* ── Format ─────────────────────────────────────────── */

  function euros(c, digits) {
    return (c / 100).toLocaleString("fr-FR", { minimumFractionDigits: digits == null ? 0 : digits, maximumFractionDigits: digits == null ? 0 : digits }) + " €";
  }
  function eur2(v) { return v == null ? "—" : v.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €"; }
  function pct(x, digits) { return x == null ? "—" : (x * 100).toLocaleString("fr-FR", { maximumFractionDigits: digits || 0 }) + " %"; }
  function signed(x) {
    if (x == null || !isFinite(x)) return null;
    var s = (x * 100).toLocaleString("fr-FR", { maximumFractionDigits: 0 });
    return (x > 0 ? "+" : x < 0 ? "" : "±") + s + " %";
  }
  function deltaNode(now, before, label) {
    var d = SM.delta(now, before);
    if (d == null) return label ? h("span", { class: "muted" }, label + " : pas de comparaison") : null;
    return h("span", { class: d >= 0.005 ? "up" : d <= -0.005 ? "down" : "muted" }, signed(d) + (label ? " " + label : ""));
  }
  function dayLabel(iso) { return CM.formatDate(iso, A.today()); }
  function shortDay(iso) { var d = iso.split("-"); return +d[2] + "/" + +d[1]; }

  /* ── Données ────────────────────────────────────────── */

  async function loadStatus() {
    try { G.status = (await A.api("GET", "/api/admin/sales?from=" + A.today() + "&to=" + A.today())).status; G.statusError = null; }
    catch (e) { G.statusError = e.message; }
  }

  /** Charge les jours manquants pour couvrir [from, to]. */
  async function ensureDays(from, to) {
    if (G.have && G.have.from <= from && G.have.to >= to) return;
    var f = G.have && G.have.from < from ? G.have.from : from, t = G.have && G.have.to > to ? G.have.to : to;
    G.loading = true;
    try {
      var r = await A.api("GET", "/api/admin/sales?from=" + f + "&to=" + t);
      G.days = r.days; G.status = r.status; G.have = { from: f, to: t }; G.error = null;
    } catch (e) { G.error = e.message; }
    G.loading = false;
  }

  async function loadMargins() {
    try {
      var r = await A.api("GET", "/api/admin/margins");
      G.margins = r.margins; G.marginsVersion = r.version; G.marginsSaved = JSON.stringify(r.margins); G.marginsError = null;
    } catch (e) { G.marginsError = e.message; }
  }
  function marginsDirty() {
    if (!G.margins) return false;
    var checked = SM.validateMargins(G.margins);
    return !checked.ok || JSON.stringify(checked.margins) !== G.marginsSaved;
  }

  async function saveMargins() {
    var checked = SM.validateMargins(G.margins);
    if (!checked.ok) { G.saveErrors = checked.errors; A.render(); return; }
    G.saving = true; G.saveErrors = null; A.render();
    try {
      var r = await A.api("PUT", "/api/admin/margins", { margins: checked.margins, base: G.marginsVersion });
      G.margins = r.margins; G.marginsVersion = r.version; G.marginsSaved = JSON.stringify(r.margins);
      A.toast("Coûts enregistrés.");
    } catch (e) {
      G.saveErrors = e.errors || [e.message + (e.conflict ? " (quelqu'un d'autre a enregistré entre-temps)" : "")];
    }
    G.saving = false; A.render();
  }

  /** Lit SumUp par morceaux jusqu'au bout, puis recharge les chiffres. */
  async function syncNow(quiet) {
    if (G.syncing) return;
    G.syncing = true; G.syncText = "Connexion à SumUp…"; if (!quiet) A.render();
    try {
      for (var i = 0; i < 200; i++) {
        var r = await A.api("POST", "/api/admin/sales", {});
        G.status = r.status;
        if (r.done) break;
        G.syncText = r.phase === "encaissements" ? "Lecture des encaissements… jusqu'au " + dayLabel(r.reached) : "Lecture des produits vendus… " + (r.reached ? dayLabel(r.reached) : "");
        if (isGestionTab()) A.render();
      }
      G.have = null; G.days = {};
      await ensureDays(SM.addDays(A.today(), -(BASIS_DAYS + 7)), A.today());
      if (!quiet) A.toast("Ventes à jour.");
    } catch (e) {
      if (!quiet) A.toast(e.message);
      await loadStatus();
    }
    G.syncing = false; G.syncText = null;
    if (!quiet || isGestionTab()) A.render();
  }

  function isGestionTab() { return ["ventes", "marges", "ingredients", "accueil"].indexOf(A.tab()) !== -1; }

  /* ── Périodes ───────────────────────────────────────── */

  var PERIODS = [
    { id: "jour", label: "Aujourd'hui" }, { id: "hier", label: "Hier" }, { id: "7j", label: "7 derniers jours" },
    { id: "30j", label: "30 derniers jours" }, { id: "mois", label: "Ce mois-ci" }, { id: "mois-1", label: "Mois dernier" }
  ];
  /** Période et période de comparaison. Les journées se comparent au même jour de la semaine précédente. */
  function period(id) {
    var t = A.today(), y = SM.addDays(t, -1);
    if (id === "jour") return { from: t, to: t, prevFrom: SM.addDays(t, -7), prevTo: SM.addDays(t, -7), vs: "vs " + CM.DAYS[SM.weekday(t)] + " dernier à la même heure", partial: true };
    if (id === "hier") return { from: y, to: y, prevFrom: SM.addDays(y, -7), prevTo: SM.addDays(y, -7), vs: "vs " + CM.DAYS[SM.weekday(y)] + " précédent" };
    if (id === "7j" || id === "30j") {
      var n = id === "7j" ? 7 : 30, from = SM.addDays(t, -n);
      return { from: from, to: y, prevFrom: SM.addDays(from, -n), prevTo: SM.addDays(from, -1), vs: "vs les " + n + " jours d'avant" };
    }
    var first = t.slice(0, 8) + "01";
    if (id === "mois") {
      var prevFirst = SM.addDays(first, -1).slice(0, 8) + "01", same = prevFirst.slice(0, 8) + t.slice(8);
      var prevLast = SM.addDays(first, -1);
      return { from: first, to: t, prevFrom: prevFirst, prevTo: same < prevLast ? same : prevLast, vs: "vs même période du mois dernier", partial: true };
    }
    var lastMonthEnd = SM.addDays(first, -1), lastMonthStart = lastMonthEnd.slice(0, 8) + "01";
    var before = SM.addDays(lastMonthStart, -1);
    return { from: lastMonthStart, to: lastMonthEnd, prevFrom: before.slice(0, 8) + "01", prevTo: before, vs: "vs le mois d'avant" };
  }

  /** Synthèse de la période précédente ; pour « aujourd'hui », seulement jusqu'à l'heure actuelle. */
  function previousSummary(p) {
    var days = G.days;
    if (p.partial && p.from === p.to) {
      // Heures révolues entières, et l'heure en cours au prorata des minutes écoulées.
      var parts = new Date().toLocaleString("en-GB", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).split(":");
      var hour = +parts[0], frac = +parts[1] / 60;
      var d = days[p.prevFrom], cut = { ca: 0, refunds: 0, tickets: 0, hours: {}, types: {} };
      if (d) Object.keys(d.hours).forEach(function (k) {
        var f = +k < hour ? 1 : +k === hour ? frac : 0;
        if (!f) return;
        var x = [Math.round(d.hours[k][0] * f), Math.round(d.hours[k][1] * f)];
        cut.ca += x[0]; cut.tickets += x[1]; cut.hours[k] = x;
      });
      var fake = {}; fake[p.prevFrom] = cut;
      return SM.summarize(fake, p.prevFrom, p.prevTo);
    }
    return SM.summarize(days, p.prevFrom, p.prevTo);
  }

  /* ── Graphiques (SVG) ───────────────────────────────── */

  function svg(tag, attrs) {
    var n = document.createElementNS("http://www.w3.org/2000/svg", tag);
    Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    for (var i = 2; i < arguments.length; i++) if (arguments[i] != null) n.append(arguments[i]);
    return n;
  }
  /** Barres verticales : [{ label, value, title, muted }]. */
  function bars(items, o) {
    o = o || {};
    var W = o.width || 720, H = 200, pad = 22, L = 56, max = Math.max.apply(null, items.map(function (x) { return x.value; }).concat([1]));
    if (max <= 1) return h("p", { class: "empty" }, "Aucune vente sur cette période.");
    var bw = (W - L) / items.length, chart = svg("svg", { viewBox: "0 0 " + W + " " + (H + pad), class: "chart", role: "img", "aria-label": o.label || "" });
    [0.5, 1].forEach(function (f) {
      chart.append(svg("line", { x1: L, x2: W, y1: H - H * f * 0.92, y2: H - H * f * 0.92, class: "chart__grid" }));
      chart.append(svg("text", { x: L - 8, y: H - H * f * 0.92 + 4, class: "chart__axis", "text-anchor": "end" }, euros(max * f)));
    });
    var every = Math.ceil(items.length / 16);
    items.forEach(function (x, i) {
      var bh = x.value / max * H * 0.92;
      var rect = svg("rect", { x: L + i * bw + bw * 0.12, y: H - bh, width: Math.max(1, bw * 0.76), height: Math.max(0, bh), rx: 2, class: "chart__bar" + (x.muted ? " is-muted" : "") }, svg("title", {}, x.title));
      chart.append(rect);
      if (i % every === 0) chart.append(svg("text", { x: L + i * bw + bw / 2, y: H + 15, class: "chart__axis", "text-anchor": "middle" }, x.label));
    });
    return chart;
  }

  /** Affluence : tickets moyens par jour de semaine et heure. */
  function heatmap(grid) {
    var hours = [], max = 0;
    grid.forEach(function (row) { row.forEach(function (v, hr) { if (v > 0 && hours.indexOf(hr) === -1) hours.push(hr); if (v > max) max = v; }); });
    hours.sort(function (a, b) { return a - b; });
    if (!hours.length) return h("p", { class: "empty" }, "Pas encore de données.");
    var full = []; for (var x = hours[0]; x <= hours[hours.length - 1]; x++) full.push(x);
    return h("div", { class: "heat-wrap" }, h("table", { class: "heat" },
      h("thead", null, h("tr", null, h("th"), full.map(function (hr) { return h("th", null, hr + "h"); }))),
      h("tbody", null, CM.DAYS.map(function (d, wd) {
        return h("tr", null, h("th", null, d.slice(0, 3)), full.map(function (hr) {
          var v = grid[wd][hr], a = max ? v / max : 0;
          return h("td", { style: "background:rgba(47,74,57," + (0.06 + a * 0.85).toFixed(2) + ");color:" + (a > 0.5 ? "#fff" : "inherit"), title: CM.DAYS[wd] + " " + hr + "h : " + v.toFixed(1) + " tickets en moyenne" }, v >= 0.5 ? Math.round(v) : "");
        }));
      }))));
  }

  /* ── Lignes de produits (ventes réelles + carte + coûts) ── */

  function menuPrices() {
    var out = {};
    (A.S.content ? A.S.content.menu : []).forEach(function (g) { g.items.forEach(function (it) { out[SM.productKey(it.name)] = { name: it.name, cat: g.title, price: Number(String(it.price).replace(",", ".")) }; }); });
    return out;
  }
  function basis() {
    var t = A.today();
    return SM.summarize(G.days, SM.addDays(t, -BASIS_DAYS), SM.addDays(t, -1));
  }
  /** Tous les produits : vendus sur la période de référence, à la carte, ou déjà chiffrés. */
  function productRows() {
    var b = basis(), menu = menuPrices(), seen = {}, list = b.productList.slice();
    list.forEach(function (p) { seen[p.key] = true; });
    Object.keys(menu).forEach(function (k) { if (!seen[k]) { seen[k] = true; list.push({ key: k, name: menu[k].name, cat: menu[k].cat, qty: 0, ttc: 0, ht: 0 }); } });
    Object.keys((G.margins && G.margins.products) || {}).forEach(function (k) { if (!seen[k]) { seen[k] = true; list.push({ key: k, name: G.margins.products[k].name, qty: 0, ttc: 0, ht: 0 }); } });
    var rows = SM.marginRows(list, G.margins || {});
    rows.forEach(function (r) {
      var m = menu[r.key];
      r.family = r.estimatedPrice ? "cuisine" : SM.familyOf(r.cat || (m && m.cat), families());
      r.menuPrice = m ? m.price : null;
      if (!r.qty && m && !r.estimatedPrice) { r.unitTtc = m.price; r.unitHt = m.price / (1 + (G.margins ? G.margins.vat : 10) / 100); if (r.cost != null) { r.unitMargin = r.unitHt - r.cost; r.foodCost = r.cost / r.unitHt; } }
      // Écart carte / caisse sur le prix catalogue (sans suppléments ni remises) quand la caisse le donne.
      var till = r.unitBase != null ? r.unitBase : r.unitTtc;
      r.tillPrice = till;
      r.priceGap = m && r.qty ? Math.abs(till - m.price) >= 0.1 : false;
    });
    return { rows: rows, basis: b };
  }

  function families() { return (G.margins && G.margins.families) || {}; }
  function famLabel(id) { return SM.FAMILY[id].label; }

  /** Catégories de caisse vues sur la période de référence (et rubriques de la carte). */
  function tillCategories(b) {
    var seen = {};
    Object.keys(b.detail.cats).forEach(function (c) { seen[c] = (seen[c] || 0) + b.detail.cats[c]; });
    b.productList.forEach(function (p) { if (p.cat && !seen[p.cat]) seen[p.cat] = 0; });
    delete seen[SM.NO_CAT]; delete seen["Montant libre"];
    return Object.keys(seen).sort(function (x, y) { return seen[y] - seen[x]; });
  }

  /**
   * Point mort du mois : charges fixes ÷ taux de marge brute mesuré (30 derniers jours, produits chiffrés).
   * Renvoie null si les charges ou le taux manquent.
   */
  function breakEven() {
    var m = G.margins;
    if (!m || !G.have) return null;
    var tot = SM.marginTotals(productRows().rows.filter(function (r) { return r.qty > 0; })), rate = tot.rate;
    var targets = SM.breakEvenTargets(m, tot);
    if (!targets) return null;
    if (targets[0] == null) return { missingRate: true, coverage: tot.coverage };
    var t = A.today(), first = t.slice(0, 8) + "01", ms = SM.summarize(G.days, first, t);
    // Objectif toujours calculable ; l'avancement est inconnu si le mois a des ventes mais aucun détail lu encore.
    var target = targets[0], done = ms.missingDays ? null : SM.caHt(ms);
    var end = SM.monthEnd(t.slice(0, 7)), openLeft = 0;
    // Jours d'ouverture restants, sans aujourd'hui : ses ventes sont déjà dans `done`.
    for (var d = SM.addDays(t, 1); d <= end; d = SM.addDays(d, 1)) if (!A.S.content || CM.hoursOn(A.S.content, d)) openLeft++;
    var left = done == null ? null : Math.max(0, target - done);
    return { target: target, done: done, rate: rate, coverage: tot.coverage, left: left, openLeft: openLeft, perDay: left != null && openLeft ? left / openLeft : null };
  }

  function progressChart(data, targets) {
    var points = data.points, last = +data.end.slice(8), current = +data.last.slice(8);
    var peak = Math.max.apply(null, [100, points[points.length - 1].value].concat(targets));
    var unit = Math.pow(10, Math.floor(Math.log10(peak / 4)));
    var max = 4 * unit * Math.ceil(peak * 1.05 / (4 * unit));
    function x(day) { return day * 100 / last; }
    function y(value) { return 100 - value * 100 / max; }
    function coordinate(p) { return x(+p.day.slice(8)) + "," + y(p.value); }
    var chart = svg("svg", { viewBox:"0 0 100 100", preserveAspectRatio:"none", "aria-hidden":"true" });
    var actual = "0,100 " + points.slice(0, current).map(coordinate).join(" ");
    chart.append(svg("polygon", { points:actual + " " + x(current) + ",100", fill:"var(--sage-100)" }));
    var plot = h("div", { class:"profit-plot" }, chart);
    for (var i = 0; i <= 4; i++) {
      var value = i * max / 4;
      chart.append(svg("line", { x1:0, x2:100, y1:y(value), y2:y(value), class:"chart__grid" }));
      plot.append(h("span", { class:"profit-y", style:"top:" + y(value) + "%" }, euros(value, max < 400 ? 2 : 0)));
    }
    [1, 7, 14, 21, last].forEach(function (day) {
      plot.append(h("span", { class:"profit-x", style:"left:" + x(day) + "%" }, day));
    });
    targets.forEach(function (target, index) {
      if (target == null) return;
      chart.append(svg("line", { x1:0, x2:100, y1:y(target), y2:y(target), class:"profit-target goal-" + index }));
    });
    chart.append(svg("polyline", { points:actual, class:"profit-curve" }));
    if (data.average != null) chart.append(svg("polyline", { points:points.slice(current - 1).map(coordinate).join(" "), class:"profit-curve forecast" }));

    var readout = h("span", { class:"profit-readout" }), cursor = h("span", { class:"profit-cursor" });
    plot.append(cursor);
    function inspect(day) {
      var p = points[Math.max(1, Math.min(points.length, day)) - 1];
      var d = +p.day.slice(8);
      cursor.style.left = x(d) + "%";
      cursor.style.setProperty("--level", y(p.value) + "%");
      readout.textContent = (p.projected ? "Projection au " : "Cumul au ") + shortDay(p.day) + " · " + euros(p.value, 2);
      plot.setAttribute("aria-valuenow", d);
      plot.setAttribute("aria-valuetext", readout.textContent);
    }
    plot.setAttribute("role", "slider");
    plot.setAttribute("aria-label", "CA HT cumulé par jour");
    plot.setAttribute("aria-valuemin", 1);
    plot.setAttribute("aria-valuemax", points.length);
    plot.tabIndex = 0;
    function point(e) {
      var box = plot.getBoundingClientRect();
      inspect(Math.round(last * (e.clientX - box.left) / box.width));
    }
    plot.onpointermove = plot.onpointerdown = point;
    plot.onpointerleave = function (e) { if (e.pointerType === "mouse") inspect(current); };
    plot.onkeydown = function (e) {
      var day = Number(plot.getAttribute("aria-valuenow"));
      var next = { ArrowLeft:day - 1, ArrowDown:day - 1, ArrowRight:day + 1, ArrowUp:day + 1, Home:1, End:points.length }[e.key];
      if (next != null) { e.preventDefault(); inspect(next); }
    };
    inspect(current);
    return h("div", null, h("div", { class:"profit-key small" },
      h("span", null, "CA HT estimé"), data.average != null && h("span", { class:"forecast" }, "Projection"), readout), plot);
  }

  function monthHistoryStart(month) {
    var basisStart = SM.addDays(SM.monthEnd(month), 1 - BASIS_DAYS);
    return month + "-01" < basisStart ? month + "-01" : basisStart;
  }

  function breakEvenPanel(m, totals) {
    var today = A.today(), current = today.slice(0, 7), month = G.breakEvenMonth || current;
    // Les jours déjà synchronisés restent consultables après la première fenêtre SumUp.
    var start = A.S.content && A.S.content.openingDate || SM.addDays(today, 1 - (G.status && G.status.historyDays || 120));
    // L’API accepte un intervalle de 800 jours, période de calcul du taux comprise.
    var earliest = SM.addDays(today, -800);
    if (start < earliest) start = earliest;
    var months = SM.monthsOf(start > today ? today : start, today).reverse().filter(function (id) {
      return monthHistoryStart(id) >= earliest;
    });
    if (months.indexOf(month) === -1) month = current;
    var picker = h("select", { "aria-label":"Mois de rentabilité", "data-fid":"profit-month",
      onchange:function (e) { G.breakEvenMonth = e.target.value === current ? null : e.target.value; A.render(); } },
      months.map(function (id) {
        var label = new Date(id + "-01T12:00Z").toLocaleDateString("fr-FR", { month:"long", year:"numeric", timeZone:"Europe/Paris" });
        return h("option", { value:id, selected:id === month }, label);
      }));
    var card = h("section", { class:"card profit" }, h("div", { class:"margin-heading" }, h("h2", null, "Seuils de rentabilité"), picker));
    function message(text) { card.append(h("div", { class:"small muted" }, text)); return card; }
    if (G.statusError || G.error) {
      message(G.statusError || G.error);
      card.append(button("Réessayer", async function () {
        G.error = null;
        await loadStatus();
        if (G.status && G.status.configured) await ensureDays(SM.addDays(today, -(BASIS_DAYS + 7)), today);
        A.render();
      }));
      return card;
    }
    if (G.status && !G.status.configured) return message("Connectez SumUp dans Ventes pour suivre la rentabilité.");
    if (!G.have) return message("Chargement des ventes…");
    if (!G.status.lastRunAt && !G.syncing) return message("Lancez la première synchronisation SumUp dans Ventes.");
    var end = SM.monthEnd(month), need = monthHistoryStart(month);
    if (G.have.from > need || G.have.to < today) {
      if (!G.loading) ensureDays(need, today).then(A.render);
      return message("Chargement des ventes…");
    }
    if (month !== current) {
      var history = SM.summarize(G.days, SM.addDays(end, 1 - BASIS_DAYS), end);
      totals = SM.marginTotals(SM.marginRows(history.productList, m).filter(function (r) { return r.qty > 0; }));
    }
    var targets = SM.breakEvenTargets(m, totals) || [null, null, null];
    var data = SM.monthlyProgress(G.days, month, today, targets, function (day) {
      var c = A.S.content;
      return !c || (!c.openingDate || day >= c.openingDate) && (c.hours.length ? CM.hoursOn(c, day) : !CM.closureOn(c, day));
    });
    if (!data) return message("Historique SumUp incomplet pour ce mois. Vérifiez la synchronisation dans Ventes.");
    var projected = data.average != null, pending = data.last < end && !projected;
    card.append(h("div", { class:"profit-summary" },
      h("div", null, h("span", { class:"stat__label" }, "CA HT au " + shortDay(data.last)), h("div", { class:"stat__value" }, euros(data.actual))),
      projected && h("div", null, h("span", { class:"stat__label" }, "Prévu au " + shortDay(end)), h("div", { class:"stat__value" }, euros(data.points[data.points.length - 1].value))),
      projected && h("div", { class:"small muted" }, euros(data.average) + " HT par jour d’ouverture sur les 7 derniers jours complets")),
      progressChart(data, targets));
    if (pending) message("Projection indisponible faute de données sur les 7 derniers jours complets.");
    if (m.fixedPartial || m.fixedProvisional) return message("Seuils suspendus tant que le budget mensuel est incomplet.");
    if (targets[0] == null) return message(m.fixedMonthly > 0
      ? "Pour calculer les seuils, il faut une marge positive et des coûts renseignés pour au moins 60 % du CA HT."
      : "Indiquez les charges fixes, le capital et le salaire dans Réglages pour afficher les seuils.");
    var labels = ["Sans salaire ni remboursement", "Capital sur 5 ans, sans salaire", "Capital sur 5 ans et salaire de la gérante"];
    card.append(h("div", { class:"profit-goals" }, labels.map(function (label, i) {
      var hit = data.crossings[i];
      var status = hit ? (hit.projected ? "Prévu le " : "Atteint le ") + CM.formatDate(hit.day, today, false)
        : pending ? "Projection indisponible" : projected ? "Hors d’atteinte à ce rythme" : "Non atteint";
      if (targets[i] == null) {
        var missing = targets[1] == null ? "Capital" : "Salaire";
        if (i === 2 && targets[1] == null && m.managerMonthly == null) missing = "Capital et salaire";
        status = missing + " à saisir dans Réglages";
      }
      return h("div", { class:"profit-goal goal-" + i },
        h("span", null, label), h("b", null, targets[i] == null ? "—" : euros(targets[i]) + " HT"),
        h("span", { class:hit && !hit.projected ? "up" : "muted" }, status));
    })));
    return message("Taux de marge brute de " + pct(totals.rate, 1) + " sur les 30 jours " +
      (month === current ? "précédents." : "terminés le " + shortDay(end) + ". Coûts et charges actuels appliqués à ce mois.") +
      (projected ? " Projection à partir de demain, hors jours de fermeture." : ""));
  }

  /* ── Accueil : statistique et « À faire » ───────────── */

  A.HOOKS.stats.push(function () {
    if (!G.status || !G.status.configured || !G.status.lastRunAt) return [];
    var t = A.today(), p = period("jour"), now = SM.summarize(G.days, t, t), before = previousSummary(p);
    var y = SM.addDays(t, -1), yesterday = SM.summarize(G.days, y, y);
    var cash = now.types.CASH ? " · dont espèces " + euros(now.types.CASH, 2) : "";
    var hint = now.tickets && before.ca ? h("span", null, A.plural(now.tickets, "ticket", "tickets") + cash + " · ", deltaNode(now.ca, before.ca, p.vs))
      : now.tickets ? A.plural(now.tickets, "ticket", "tickets") + cash : "Hier : " + euros(yesterday.ca) + ", " + A.plural(yesterday.tickets, "ticket", "tickets");
    var out = [{ label: "Ventes aujourd'hui", value: euros(now.ca), hint: hint }];
    var be = breakEven();
    if (be && !be.missingRate && be.done != null) out.push({ label: "Point mort du mois (HT estimé)", value: euros(be.done) + " / " + euros(be.target),
      hint: be.left ? "Encore " + euros(be.left) + (be.perDay != null ? ", soit " + euros(be.perDay) + " par jour d'ouverture restant après aujourd'hui" : "") : "Charges fixes couvertes hors salaire de la gérante et remboursement du capital." });
    return out;
  });

  A.HOOKS.todos.push(function () {
    var out = [];
    if (G.status && !G.status.configured) {
      out.push({ level: "idea", title: "Connecter SumUp", text: "Pour suivre les ventes et les marges : ajoutez la clé API SumUp (SUMUP_API_KEY) dans Vercel.", actions: [{ label: "Voir comment", go: "ventes" }] });
      return out;
    }
    if (G.status && G.status.lastError) out.push({ level: "warn", title: "La lecture des ventes SumUp a échoué", text: G.status.lastError, actions: [{ label: "Réessayer", run: function () { syncNow(false); } }] });
    if (!G.margins || !G.have) return out;
    var pr = productRows(), sold = pr.rows.filter(function (r) { return r.qty > 0; });
    var missing = sold.filter(function (r) { return r.cost == null; });
    if (missing.length) {
      var totals = SM.marginTotals(sold);
      out.push({ level: "warn", title: A.plural(missing.length, "produit vendu sans coût", "produits vendus sans coût"),
        text: "La marge n'est calculée que sur " + pct(totals.coverage) + " du chiffre d'affaires. " + missing.slice(0, 4).map(function (r) { return r.name; }).join(", ") + (missing.length > 4 ? "…" : ""),
        actions: [{ label: "Renseigner les coûts", go: "marges" }] });
    }
    var gaps = sold.filter(function (r) { return r.priceGap; });
    if (gaps.length) out.push({ level: "warn", title: "Prix différents entre la carte du site et la caisse",
      text: gaps.slice(0, 3).map(function (r) { return r.name + " : carte " + eur2(r.menuPrice) + ", caisse " + eur2(r.tillPrice); }).join(" · "),
      actions: [{ label: "Corriger la carte", go: "carte" }] });
    var high = sold.filter(function (r) { return SM.foodCostLevel(r.foodCost, r.family) === "high"; });
    if (high.length) out.push({ level: "info", title: A.plural(high.length, "produit au coût élevé pour sa famille", "produits au coût élevé pour leur famille"),
      text: high.slice(0, 4).map(function (r) { return r.name + " " + pct(r.foodCost); }).join(" · ") + ". Revoir le prix, la portion ou le fournisseur ?",
      actions: [{ label: "Voir les marges", go: "marges" }] });
    var b = pr.basis;
    var unsorted = tillCategories(b).filter(function (c) { return !families()[c] && SM.guessFamily(c) === "autre"; });
    if (unsorted.length) out.push({ level: "warn", title: A.plural(unsorted.length, "catégorie de caisse à ranger", "catégories de caisse à ranger"),
      text: unsorted.slice(0, 4).join(", ") + " : choisissez sa famille (boissons, pâtisserie, livres…) pour des marges justes.", actions: [{ label: "Ranger", go: "marges" }] });
    if (b.productTtc && b.customTtc / b.productTtc > 0.03) out.push({ level: "warn", title: "Montants libres : " + pct(b.customTtc / b.productTtc) + " des ventes",
      text: euros(b.customTtc) + " encaissés en « montant libre » sur " + BASIS_DAYS + " jours : ni produit, ni coût, ni marge. Mieux vaut créer les produits dans la caisse SumUp.", actions: [{ label: "Voir les ventes", go: "ventes" }] });
    // Rapprochement des deux sources SumUp sur 7 jours lus : produits vendus (avant remboursements) et encaissements.
    var t = A.today(), w = SM.summarize(G.days, SM.addDays(t, -7), SM.addDays(t, -1)), paid = w.ca + w.refunds;
    if (w.productDays === 7 && (paid > 5000 || w.productTtc > 5000) && Math.abs(w.productTtc - paid) / Math.max(paid, w.productTtc) > 0.03) out.push({ level: "info", title: "Produits et encaissements ne concordent pas",
      text: "Sur 7 jours : " + euros(w.productTtc) + " de produits vendus pour " + euros(paid) + " encaissés. Pourboires, ventes non clôturées, remise ou lecture incomplète ? Actualisez les ventes ; si l'écart reste, vérifiez dans SumUp.",
      actions: [{ label: "Actualiser", run: function () { syncNow(false); } }] });
    return out;
  });

  A.HOOKS.counts.push(function () {
    if (!G.margins || !G.have) return {};
    var pr = productRows(), missing = pr.rows.filter(function (r) { return r.qty > 0 && r.cost == null; }).length;
    missing += tillCategories(pr.basis).filter(function (c) { return !families()[c] && SM.guessFamily(c) === "autre"; }).length;
    return missing ? { marges: missing } : {};
  });

  A.HOOKS.dirty.push(marginsDirty);

  A.HOOKS.ready.push(async function () {
    await Promise.all([loadStatus(), loadMargins()]);
    if (G.status && G.status.configured) {
      await ensureDays(SM.addDays(A.today(), -(BASIS_DAYS + 7)), A.today());
      A.render();
      // Chiffres de plus de 15 minutes : on relit SumUp en arrière-plan.
      var age = G.status.lastRunAt ? Date.now() - new Date(G.status.lastRunAt) : Infinity;
      if (age > 15 * 60000 && !G.status.lastError) syncNow(true);
    } else A.render();
  });

  /* ── Pages ──────────────────────────────────────────── */

  function syncLine() {
    var st = G.status;
    if (!st) return null;
    return h("span", { class: "small muted" },
      G.syncing ? G.syncText : st.lastDoneAt ? "SumUp · à jour " + A.ago(st.lastDoneAt) : st.lastRunAt ? "SumUp · lecture en cours" : "SumUp · jamais lu");
  }
  function syncButton() { return button(G.syncing ? "Lecture…" : "Actualiser", function () { syncNow(false); }, { disabled: G.syncing }); }

  function notConfigured() {
    return h("div", { class: "card" }, h("h2", null, "Connecter SumUp"),
      h("p", null, "Les ventes viennent de votre caisse SumUp. Pour les afficher ici :"),
      h("ol", { class: "steps" },
        h("li", null, "Dans SumUp : ", h("b", null, "Paramètres → Développeurs → Clés API"), ", créez une clé."),
        h("li", null, "Dans Vercel : ajoutez-la dans la variable ", h("code", null, "SUMUP_API_KEY"), ", avec ", h("code", null, "SUPABASE_URL"), " et ", h("code", null, "SUPABASE_SERVICE_ROLE_KEY"), ", puis redéployez."),
        h("li", null, "Revenez ici : la première lecture récupère les " + (G.status ? G.status.historyDays : 120) + " derniers jours.")));
  }

  A.VIEWS.ventes = function () {
    if (G.statusError) return [head("Ventes"), h("div", { class: "alert alert--error" }, G.statusError)];
    if (!G.status) return [head("Ventes"), h("p", { class: "muted" }, "Chargement…")];
    if (!G.status.configured) return [head("Ventes", "Chiffre d'affaires, tickets, affluence et produits, depuis la caisse SumUp."), notConfigured()];
    if (!G.status.lastDoneAt && !G.syncing) return [head("Ventes", null, syncButton()),
      h("div", { class: "card" }, h("h2", null, "Première lecture"), h("p", null, "SumUp est connecté. La première lecture récupère l'historique des " + G.status.historyDays + " derniers jours : quelques minutes, à faire une fois."),
        G.status.lastError && h("div", { class: "alert alert--error" }, G.status.lastError),
        h("div", { class: "toolbar" }, button("Lancer la lecture", function () { syncNow(false); }, { cls: "btn--gold" })))];

    var p = period(G.period);
    var need = p.prevFrom < p.from ? p.prevFrom : p.from;
    if (!G.have || G.have.from > need || G.have.to < p.to) {
      if (!G.loading) ensureDays(need, A.today()).then(A.render);
      return [head("Ventes", null, h("div", { class: "head-actions" }, syncLine(), syncButton())), h("p", { class: "muted" }, "Chargement des chiffres…")];
    }
    var s = SM.summarize(G.days, p.from, p.to), b = previousSummary(p), fams = families();
    var rows = SM.marginRows(s.productList, G.margins || {}), totals = SM.marginTotals(rows);
    rows.forEach(function (r) { r.family = SM.familyOf(r.cat, fams); });
    var famRows = SM.familyRows(rows, fams);
    var single = p.from === p.to;
    var typesTotal = Object.keys(s.types).reduce(function (a, k) { return a + s.types[k]; }, 0);
    var ht = SM.caHt(s), htBefore = SM.caHt(b), hasProducts = ht != null;
    var dt = s.detail, perTicket = dt.sales ? dt.items / dt.sales : null, perTicketBefore = b.detail.sales ? b.detail.items / b.detail.sales : null;

    return [
      head("Ventes", null, h("div", { class: "head-actions" }, syncLine(), syncButton())),
      G.error && h("div", { class: "alert alert--error" }, G.error),
      G.status.phase === "produits" && h("div", { class: "alert alert--info" }, "Lecture du détail des ventes en cours : familles, ventes associées et TVA peuvent être incomplets d'ici la fin."),
      h("div", { class: "chips", role: "group", "aria-label": "Période" }, PERIODS.map(function (x) {
        return h("button", { type: "button", class: "chip" + (x.id === G.period ? " is-on" : ""), "aria-pressed": x.id === G.period ? "true" : "false", onclick: function () { G.period = x.id; A.render(); } }, x.label);
      })),
      h("p", { class: "small muted", style: "margin:.5rem 0 1rem" }, single ? A.cap(dayLabel(p.from)) : "Du " + dayLabel(p.from) + " au " + dayLabel(p.to), " · ", p.vs.replace(/^vs /, "comparé à : ")),
      h("div", { class: "stats" },
        // HT : comparable d'un mois à l'autre quel que soit le mélange de TVA (5,5 %, 10 %, 20 %).
        hasProducts && !(p.partial && single) ? statBox("Chiffre d'affaires HT (estimé)", h("span", { title: "Encaissé TTC, net des remboursements, × part HT des ventes de la période (mélange des taux de TVA). Les remboursements ne disent pas leur taux : léger écart possible." }, "≈ " + euros(ht)), h("span", null, "TTC " + euros(s.ca) + " · ", deltaNode(ht, htBefore || 0)))
          : statBox("Chiffre d'affaires TTC", euros(s.ca), h("span", null, hasProducts ? h("span", { title: "Estimé : encaissé × part HT des ventes" }, "HT ≈ " + euros(ht) + " · ") : "", deltaNode(s.ca, b.ca))),
        statBox("Tickets", s.tickets.toLocaleString("fr-FR"), single ? deltaNode(s.tickets, b.tickets) : h("span", null, s.openDays ? Math.round(s.tickets / s.openDays) + " par jour ouvert · " : "", deltaNode(s.tickets, b.tickets))),
        statBox("Panier moyen TTC", euros(s.basket, 2), h("span", null, perTicket != null ? perTicket.toLocaleString("fr-FR", { maximumFractionDigits: 1 }) + " article" + (perTicket >= 2 ? "s" : "") + " par ticket · " : "", deltaNode(s.basket, b.basket))),
        statBox("Marge brute HT", totals.rate == null ? "—" : euros(totals.margin),
          totals.rate == null ? (rows.length ? "Renseignez les coûts dans Marges" : "Pas de détail produit") : "Taux " + pct(totals.rate) + " · chiffré sur " + pct(totals.coverage) + " du CA")),
      h("div", { class: "card" }, h("h2", null, single ? "Chiffre d'affaires par heure" : "Chiffre d'affaires par jour"),
        single ? bars(s.byHour.map(function (x, hr) { return { label: hr + "h", value: x[0], title: hr + "h : " + euros(x[0]) + " · " + x[1] + " tickets" }; }).filter(function (x, hr) { return hr >= 7 && hr <= 20; }), { label: "Chiffre d'affaires par heure" })
          : bars(s.byDay.map(function (d) { return { label: shortDay(d.day), value: d.ca, muted: !d.tickets, title: A.cap(dayLabel(d.day)) + " : " + euros(d.ca) + " · " + d.tickets + " tickets" }; }), { label: "Chiffre d'affaires par jour" })),
      famRows.length ? h("div", { class: "grid2" },
        h("div", { class: "card" }, h("h2", null, "Par famille"),
          h("p", { class: "small muted" }, "Ce qui fait le chiffre, et ce qui fait la marge. Familles réglables dans ", h("a", { href: "#marges" }, "Marges"), "."),
          h("div", { class: "table-wrap" }, h("table", { class: "data" },
            h("thead", null, h("tr", null, h("th", null, "Famille"), h("th", { class: "num" }, "CA HT"), h("th", { class: "num" }, "Part"), h("th", { class: "num" }, "Marge HT"), h("th", { class: "num" }, "Taux"))),
            h("tbody", null, famRows.map(function (f) {
              return h("tr", null, h("td", null, f.label), h("td", { class: "num" }, euros(f.ht)), h("td", { class: "num muted" }, pct(s.productHt ? f.ht / s.productHt : 0)),
                h("td", { class: "num" }, f.rate == null ? h("a", { href: "#marges", class: "small" }, "coûts ?") : euros(f.margin)),
                h("td", { class: "num" }, f.rate == null ? "—" : h("span", { title: "Chiffré sur " + pct(f.coverage) + " du CA de la famille" }, pct(f.rate))));
            })))),
          s.customTtc ? h("p", { class: "small muted" }, "Dont montants libres (hors catalogue) : " + euros(s.customTtc) + " TTC, " + pct(s.productTtc ? s.customTtc / s.productTtc : 0) + " des ventes.") : null),
        h("div", { class: "card" }, h("h2", null, "Ventes associées"),
          !dt.sales ? h("p", { class: "empty" }, "Détail par ticket pas encore lu pour cette période.") : h("ul", { class: "split-list" },
            attachLine("Boisson + pâtisserie ou cuisine", SM.attach(dt, fams, "boissons", "cuisine"), dt.sales, SM.attach(b.detail, fams, "boissons", "cuisine"), b.detail.sales),
            attachLine("Tickets avec une formule", SM.salesWith(dt, fams, "formules"), dt.sales, SM.salesWith(b.detail, fams, "formules"), b.detail.sales),
            SM.salesWith(dt, fams, "livres") ? attachLine("Tickets avec un livre", SM.salesWith(dt, fams, "livres"), dt.sales, SM.salesWith(b.detail, fams, "livres"), b.detail.sales) : null,
            h("li", null, h("span", null, "Articles par ticket"), h("b", null, perTicket.toLocaleString("fr-FR", { maximumFractionDigits: 2 })), deltaNode(perTicket, perTicketBefore))),
          dt.sales ? h("p", { class: "small muted" }, "Part des tickets. Le levier le plus direct sur le panier moyen : proposer la pâtisserie avec le café.") : null)) : null,
      h("div", { class: "grid2" },
        !single && h("div", { class: "card" }, h("h2", null, "Jour type"),
          h("p", { class: "small muted" }, "Chiffre d'affaires TTC moyen par jour d'ouverture, selon le jour de la semaine."),
          bars(s.byWeekday.map(function (w, i) { return { label: CM.DAYS[i].slice(0, 3), value: w.days ? Math.round(w.ca / w.days) : 0, muted: !w.days, title: A.cap(CM.DAYS[i]) + " : " + (w.days ? euros(w.ca / w.days) + " en moyenne sur " + A.plural(w.days, "jour", "jours") + " · " + Math.round(w.tickets / w.days) + " tickets" : "pas ouvert sur la période") }; }), { label: "Chiffre d'affaires moyen par jour de semaine", width: 400 })),
        !single && h("div", { class: "card" }, h("h2", null, "Affluence"), h("p", { class: "small muted" }, "Tickets moyens par heure, les jours d'ouverture : utile pour caler les plannings."), heatmap(s.grid)),
        h("div", { class: "card" }, h("h2", null, "Encaissements"),
          typesTotal ? h("ul", { class: "split-list" }, Object.keys(s.types).sort(function (x, y) { return s.types[y] - s.types[x]; }).map(function (k) {
            return h("li", null, h("span", null, TYPE_LABELS[k] || k), h("b", null, euros(s.types[k], k === "CASH" ? 2 : 0)), h("span", { class: "muted" }, pct(s.types[k] / typesTotal)));
          })) : h("p", { class: "empty" }, "Aucun encaissement."),
          s.refunds ? h("p", { class: "small muted" }, "Remboursements : " + euros(s.refunds, 2)) : null,
          Object.keys(dt.vat).length ? h("div", null, h("h3", { class: "small", style: "margin:1rem 0 .3rem" }, "TVA collectée"),
            h("ul", { class: "split-list" }, Object.keys(dt.vat).sort(function (x, y) { return parseFloat(y) - parseFloat(x); }).map(function (k) {
              var v = dt.vat[k];
              return h("li", null, h("span", null, (k === "?" ? "Taux inconnu" : k.replace(".", ",") + " %"), h("span", { class: "muted small" }, " · base " + euros(v.ht) + " HT")), h("b", null, euros(v.ttc - v.ht, 2)));
            })), h("p", { class: "small muted" }, "D'après les ventes (avant remboursements)."))
            : null,
          s.missingDays ? h("p", { class: "small muted" }, A.plural(s.missingDays, "jour", "jours") + " de la période pas encore lus.") : null)),
      h("div", { class: "card" }, h("h2", null, "Produits vendus"),
        !rows.length ? h("p", { class: "empty" }, s.productDays ? "Aucun produit sur la période." : "Le détail des produits n'est pas encore lu pour cette période.") :
          h("div", { class: "table-wrap" }, h("table", { class: "data" },
            h("thead", null, h("tr", null, h("th", null, "Produit"), h("th", null, "Famille"), h("th", { class: "num" }, "Qté"), h("th", { class: "num" }, "CA TTC"), h("th", { class: "num" }, "Part"), h("th", { class: "num" }, "Coût / prix HT"), h("th", { class: "num" }, "Marge HT"))),
            h("tbody", null, rows.map(function (r) {
              return h("tr", null, h("td", null, r.name, r.estimatedMix && h("a", { href:"#marges", class:"small" }, " · coût estimé")), h("td", { class: "small muted" }, famLabel(r.family)), h("td", { class: "num" }, r.qty.toLocaleString("fr-FR")), h("td", { class: "num" }, euros(r.ttc)), h("td", { class: "num muted" }, pct(s.productTtc ? r.ttc / s.productTtc : 0, 1)),
                h("td", { class: "num" }, foodCostTag(r.foodCost, r.family)), h("td", { class: "num" }, r.margin == null ? h("a", { href: "#marges", class: "small" }, "coût ?") : euros(r.margin)));
            })))))
    ];
  };

  function attachLine(label, n, total, nBefore, totalBefore) {
    var r = total ? n / total : 0, rb = totalBefore ? nBefore / totalBefore : null;
    return h("li", null, h("span", null, label), h("b", null, pct(r)), rb == null ? h("span", { class: "muted" }, "") : h("span", { class: r - rb >= 0.005 ? "up" : r - rb <= -0.005 ? "down" : "muted" }, (r - rb >= 0 ? "+" : "") + Math.round((r - rb) * 100) + " pt"));
  }

  function statBox(label, value, hint) {
    return h("div", { class: "stat" }, h("div", { class: "stat__label" }, label), h("div", { class: "stat__value" }, value), hint && h("div", { class: "stat__hint" }, hint));
  }
  function foodCostTag(r, family) {
    var lvl = SM.foodCostLevel(r, family);
    return lvl ? h("span", { class: "fc fc--" + lvl }, pct(r)) : h("span", { class: "muted" }, "—");
  }

  function marginsGuard(title, sub) {
    if (G.marginsError) return [head(title, sub), h("div", { class: "alert alert--error" }, G.marginsError)];
    if (!G.margins) return [head(title, sub), h("p", { class: "muted" }, "Chargement…")];
    return null;
  }
  function saveBar() {
    if (!marginsDirty() && !G.saveErrors) return null;
    return h("div", { class: "savebar", role: "status" },
      h("div", null, h("b", null, G.saveErrors ? "À corriger avant d'enregistrer :" : "Coûts modifiés, pas encore enregistrés"),
        G.saveErrors && h("ul", null, G.saveErrors.slice(0, 6).map(function (e) { return h("li", null, e); }))),
      h("div", { class: "toolbar", style: "margin:0" },
        button("Annuler", function () { G.margins = JSON.parse(G.marginsSaved); G.saveErrors = null; A.render(); }),
        button(G.saving ? "Enregistrement…" : "Enregistrer", saveMargins, { cls: "btn--gold", disabled: G.saving || !marginsDirty() })));
  }
  // Pendant la saisie, seule la barre d'enregistrement change : pas de nouveau rendu de la page (le champ garderait
  // mal le focus, et le « change » au départ du champ relancerait un rendu en plein rendu).
  function edited(full) {
    if (full) { A.render(); return; }
    var bar = document.querySelector(".savebar"), next = saveBar(), headEl = document.querySelector(".page__head");
    if (bar && next) bar.replaceWith(next);
    else if (bar) bar.remove();
    else if (next && headEl) headEl.after(next);
  }

  A.stageFixedBudget = function (cents, provisional) {
    if (!G.margins || G.saving || marginsDirty()) return A.toast("Enregistrez les modifications en cours dans Marges avant de reporter ce montant.");
    G.margins.fixedMonthly = cents / 100;
    G.margins.fixedProvisional = !!provisional;
    G.margins.fixedPartial = true;
    G.panels.settings = true;
    A.go("marges");
  };

  function panelButton(id, label) {
    return h("button", { type:"button", class:"margin-toggle", "data-fid":"margin-" + id,
      "aria-expanded":String(!!G.panels[id]), onclick:function () {
        G.panels[id] = !G.panels[id]; A.render();
      } }, label);
  }

  function fixedStat(m, totals) {
    var targets = SM.breakEvenTargets(m, totals);
    var stat = statBox("Charges fixes / mois", m.fixedMonthly == null || !Number.isFinite(Number(m.fixedMonthly)) ? "—" : eur2(Number(m.fixedMonthly)) + (m.fixedProvisional ? "" : " HT"),
          m.fixedProvisional ? "Budget provisoire" : m.fixedPartial ? "Point mort suspendu" :
            targets && targets[0] != null ? "Point mort · " + euros(targets[0]) + " HT" : targets ? "Marge positive et couverture ≥ 60 %" : null);
    stat.classList.add("fixed-stat");
    return stat;
  }

  function marginSettings(m, totals) {
    function amount(key, label) {
      return h("label", null, label,
        h("input", { inputmode:"decimal", value:m[key] == null ? "" : String(m[key]).replace(".", ","),
          "aria-label":key === "fixedMonthly" ? (m.fixedProvisional ? "Budget mensuel provisoire en euros" : "Charges fixes mensuelles HT en euros") : label,
          "data-fid":"margin-" + key, oninput:function (e) {
            var v = e.target.value.replace(/\s/g, "").replace(",", ".");
            m[key] = v === "" ? null : v; edited(false);
            document.querySelector(".fixed-stat").replaceWith(fixedStat(m, totals));
            document.querySelector(".profit").replaceWith(breakEvenPanel(m, totals));
          } }));
    }
    return h("div", { class:"card margin-settings" },
      h("div", { class:"small muted" }, "Saisissez les charges fixes hors salaire de la gérante et hors remboursement du capital. Le capital est réparti sur 60 mois, sans intérêts. Pour le salaire, indiquez le coût total pour le café, cotisations comprises."),
      amount("fixedMonthly", m.fixedProvisional ? "Budget provisoire / mois (€)" : "Charges fixes HT / mois (€)"),
      amount("capital", "Capital total à rembourser (€)"),
      amount("managerMonthly", "Salaire chargé de la gérante / mois (€)"),
      h("label", null, "TVA par défaut (%)",
        h("input", { type:"number", min:0, max:30, step:0.1, value:m.vat, "aria-label":"TVA par défaut en %",
          oninput:function (e) { m.vat = Number(e.target.value); edited(false); } })),
      h("div", null, h("label", { class:"check" },
        h("input", { type:"checkbox", checked:!!m.fixedPartial, disabled:!!m.fixedProvisional,
          onchange:function (e) { m.fixedPartial = e.target.checked; edited(true); } }), "Budget incomplet"),
        h("div", { class:"small muted" }, m.fixedPartial && "Point mort suspendu · ",
          h("a", { href:"#finances" }, m.fixedProvisional ? "TVA à confirmer dans Finances" : "Finances"))));
  }

  function materialUsage(m, sold, totals) {
    if (!totals.coveredHt) return null;
    var used = new Map();
    sold.forEach(function (r) {
      if (r.cost == null) return;
      SM.recipeParts(m, r.key).forEach(function (part) {
        var p = part.entry;
        p.recipe.forEach(function (l) {
          used.set(l.ing, (used.get(l.ing) || 0) + l.qty * r.qty * part.share / (p.portions || 1));
        });
      });
    });
    return h("div", { class:"card" },
      h("h2", null, "Consommation estimée"),
      h("p", { class:"small muted" }, "Sur " + euros(totals.coveredHt) + " de ventes HT, hors pertes. Le total inclut aussi les provisions et coûts directs."),
      h("ul", { class:"split-list" }, m.ingredients.filter(function(i){return used.has(i.id);}).map(function(i) {
        var q = used.get(i.id), unit = SM.UNITS[i.packUnit];
        return h("li", null, h("span", null, i.name),
          h("span", null, (q/unit.factor).toLocaleString("fr-FR",{maximumFractionDigits:3})+" "+unit.base),
          h("b", null, eur2(q*SM.unitPrice(i))));
      })));
  }

  function pastries(m, rows) {
    var items = rows.filter(function (r) { return m.products[r.key] && m.products[r.key].estimate; });
    if (!items.length) return null;
    var group = rows.find(function (r) { return r.key === "patisserie"; });
    var details = G.panels.pastries;
    var labels = ["Prix TTC", "Coût HT", "Marge HT", "Marge (%)"];
    if (details) labels.push("Prix HT", "10 % d’invendus");
    return h("section", { class:"card" },
      h("div", { class:"margin-heading" }, h("h2", null, "Pâtisseries maison"), panelButton("pastries", "Détails")),
      h("div", { class:"table-wrap pastry-list" + (details ? " pastry-list--full" : "") }, h("table", { class:"data" },
        h("thead", null, h("tr", null, h("th", null, "Produit"),
          labels.map(function (label) { return h("th", { class:"num" }, label); }), h("th"))),
        h("tbody", null, items.map(function (r) {
          var source = r.estimatedPrice ? m.products[r.key].estimate.source : "SumUp · " + A.plural(r.qty, "vente", "ventes");
          var values = [(r.estimatedPrice ? "≈ " : "") + eur2(r.unitTtc), eur2(r.cost), eur2(r.unitMargin),
            r.foodCost == null ? "—" : pct(1 - r.foodCost, 1)];
          if (details) values.push(eur2(r.unitHt), r.foodCost == null ? "—" : pct(1 - r.foodCost / 0.9, 1));
          return h("tr", null, h("td", null, h("b", null, r.name), details && h("div", { class:"small muted" }, source)),
            values.map(function (v, i) { return h("td", { class:"num", "data-label":labels[i] }, v); }),
            h("td", { class:"recipe-action" }, button("Recette", function () {
              G.open[r.key] = true; A.render();
              document.getElementById("recipe-" + r.key.replace(/ /g, "-")).scrollIntoView({ block:"center" });
            }, { cls:"btn--light btn--small" })));
        })))),
      details && h("div", { class:"pastry-notes small muted" },
        "Estimations par pièce hors main-d’œuvre et charges fixes. Les 10 % d’invendus sont simulés.",
        group && h("div", null, "SumUp · Pâtisserie · " + group.qty + " pièces · " + eur2(group.cost) + " de coût unitaire" +
          (group.estimatedMix ? " estimé" : "")),
        m.pastryMix != null && (!group || group.estimatedMix) && h("div", { class:"toolbar" },
          h("label", { class:"inline-input" }, "Part estimée de cookies",
            h("input", { type:"number", min:0, max:100, step:1, value:m.pastryMix, style:"width:5rem",
              onchange:function (e) { if (e.target.value && e.target.validity.valid) m.pastryMix = Number(e.target.value); edited(true); } }), "%"),
          h("span", null, "Cinnamon rolls · " + (100 - m.pastryMix) + " %"))));
  }

  A.VIEWS.marges = function () {
    var title = "Marges", sub = "SumUp · " + BASIS_DAYS + " derniers jours";
    var guard = marginsGuard(title, sub);
    if (guard) return guard;
    var m = G.margins, pr = productRows(), rows = pr.rows;
    var sold = rows.filter(function (r) { return r.qty > 0; }), totals = SM.marginTotals(sold);
    var famRows = SM.familyRows(sold, m.families), cats = tillCategories(pr.basis);
    var ings = {}; m.ingredients.forEach(function (i) { ings[i.id] = i; });

    function entry(key, name) { return m.products[key] || (m.products[key] = { name: name, cost: null, recipe: [] }); }

    return [
      head(title, sub, panelButton("settings", "Réglages")),
      saveBar(),
      G.panels.settings && marginSettings(m, totals),
      h("div", { class:"stats margin-stats" },
        statBox("Marge brute HT", totals.rate == null ? "—" : euros(totals.margin),
          totals.rate == null ? null : pct(totals.rate) + " du CA couvert"),
        statBox("Coûts variables HT", totals.coveredHt ? euros(totals.coveredHt - totals.margin) : "—",
          totals.coveredHt ? panelButton("usage", "Consommation") : null),
        fixedStat(m, totals),
        statBox("CA couvert", totals.ht ? pct(totals.coverage) : "—", totals.missing ? A.plural(totals.missing, "coût manquant", "coûts manquants") : totals.ht ? "Coûts complets" : null)),
      G.panels.usage && materialUsage(m,sold,totals),
      breakEvenPanel(m, totals),
      pastries(m,rows),
      h("div", { class:"card" },
        h("div", { class:"margin-heading" }, h("h2", null, "Marges par famille"), panelButton("categories", "Catégories")),
        !famRows.length ? h("p", { class: "empty" }, "Pas encore de ventes lues.") : h("div", { class: "table-wrap" }, h("table", { class: "data" },
            h("thead", null, h("tr", null, h("th", null, "Famille"), h("th", { class: "num" }, "CA HT"), h("th", { class: "num" }, "Marge HT"), h("th", { class: "num" }, "Coût moyen"), h("th", { class: "num" }, "Repère"))),
            h("tbody", null, famRows.map(function (f) {
              var c = SM.FAMILY[f.id].cost;
              return h("tr", null, h("td", null, f.label, f.missing ? h("span", { class: "muted small" }, " · " + f.missing + " sans coût") : null), h("td", { class: "num" }, euros(f.ht)),
                h("td", { class: "num" }, f.rate == null ? "—" : euros(f.margin)), h("td", { class: "num" }, f.rate == null ? "—" : foodCostTag(1 - f.rate, f.id)),
                h("td", { class: "num small muted" }, "≤ " + pct(c[0])));
            })))),
        G.panels.categories && h("div", { class:"margin-categories" },
          !cats.length ? h("p", { class: "empty" }, "Aucune catégorie lue dans SumUp pour l'instant.") : h("ul", { class: "split-list" }, cats.map(function (c) {
            var set = m.families[c], cur = SM.familyOf(c, m.families);
            return h("li", null, h("span", null, c), h("select", { "aria-label": "Famille de " + c, onchange: function (e) { m.families[c] = e.target.value; edited(true); } },
              SM.FAMILIES.map(function (f) { return h("option", { value: f.id, selected: f.id === cur }, f.label); })),
              h("span", { class: "muted small" }, set ? "" : cur === "autre" ? "à ranger" : "auto"));
          })),
          h("span", { class: "small muted" }, "Montants libres · Autre"))),
      h("div", { class: "card" },
        h("div", { class:"margin-heading" }, h("h2", null, "Produits"), h("a", { class:"small", href:"#ingredients" }, "Ingrédients")),
        h("div", { class: "table-wrap" }, h("table", { class: "data data--margins" },
        h("thead", null, h("tr", null, h("th", null, "Produit"), h("th", { class: "num" }, "Prix TTC"), h("th", { class: "num" }, "Coût HT"), h("th", { class: "num" }, "Coût matière"), h("th", { class: "num" }, "Marge / unité HT"), h("th", { class: "num" }, "Vendus"), h("th", { class: "num" }, "Marge " + BASIS_DAYS + " j"), h("th"))),
        h("tbody", null, rows.map(function (r) {
          var e = m.products[r.key], hasRecipe = e && e.recipe && e.recipe.length, isOpen = G.open[r.key];
          var costCell = hasRecipe ? eur2(r.cost)
            : h("input", { class: "cost-input", inputmode: "decimal", value: e && e.cost != null ? String(e.cost).replace(".", ",") : "", placeholder: r.estimatedMix ? eur2(r.cost) : "0,00", "aria-label": "Coût HT de " + r.name,
                oninput: function (ev) { var v = ev.target.value.trim(); var x = entry(r.key, r.name); x.cost = v === "" ? null : v.replace(",", "."); edited(false); },
                onchange: function () { A.render(); } });
          var main = h("tr", { class: isOpen ? "is-open" : "", id:"recipe-" + r.key.replace(/ /g, "-") },
            h("td", null, r.name, h("span", { class: "muted small" }, " · " + famLabel(r.family)), r.priceGap && h("span", { class: "tag tag--warn", title: "Prix catalogue moyen en caisse " + eur2(r.tillPrice) + " (hors suppléments)" }, "carte " + eur2(r.menuPrice)), !r.qty && h("span", { class: "muted small" }, r.menuPrice != null ? " · pas vendu" : "")),
            h("td", { class: "num" }, r.estimatedPrice && "≈ ", r.unitTtc ? eur2(r.unitTtc) : "—"),
            h("td", { class: "num" }, costCell, r.estimatedMix && h("span", { class:"tag tag--info" }, "estimé")),
            h("td", { class: "num" }, foodCostTag(r.foodCost, r.family)),
            h("td", { class: "num" }, r.unitMargin == null ? "—" : eur2(r.unitMargin)),
            h("td", { class: "num" }, r.qty ? r.qty.toLocaleString("fr-FR") : "—"),
            h("td", { class: "num" }, r.margin == null ? "—" : euros(r.margin)),
            h("td", null, h("button", { type: "button", class: "btn btn--light btn--small", "aria-expanded": isOpen ? "true" : "false", onclick: function () { G.open[r.key] = !isOpen; A.render(); } }, hasRecipe ? "Recette" : "+ Recette")));
          if (!isOpen) return main;
          // La fiche n'est créée qu'au premier ingrédient ajouté : déplier une ligne ne modifie rien.
          var x = m.products[r.key] || { name: r.name, cost: null, recipe: [] };
          var editor = h("tr", { class: "recipe-row" }, h("td", { colspan: 8 }, h("div", { class: "recipe" },
            h("p", { class: "small muted" }, "Quantités pour la préparation entière."),
            hasRecipe ? h("label", { class: "inline-input" }, "Portions par préparation",
              h("input", { type:"number", min:1, step:1, style:"max-width:6rem", value:x.portions == null ? 1 : x.portions,
                oninput:function (ev) { x.portions = Number(ev.target.value); edited(false); }, onchange:function () { A.render(); } })) : null,
            hasRecipe && x.batchExtra != null ? h("label", { class:"inline-input" }, "Levure, sel, épices par fournée",
              h("input", { type:"number", min:0, step:0.01, style:"max-width:6rem", value:x.batchExtra,
                onchange:function (ev) { x.batchExtra = Number(ev.target.value); edited(true); } }), " € HT") : null,
            !m.ingredients.length ? h("p", { class: "empty" }, "Aucun ingrédient : créez-les dans l'onglet Ingrédients.") :
              x.recipe.map(function (line, i) {
                var ing = ings[line.ing], unitP = SM.unitPrice(ing);
                return h("div", { class: "recipe__line" },
                  h("select", { "aria-label": "Ingrédient", onchange: function (ev) { line.ing = ev.target.value; edited(true); } },
                    m.ingredients.map(function (o) { return h("option", { value: o.id, selected: o.id === line.ing }, o.name); })),
                  h("label", { class: "inline-input" }, h("input", { inputmode: "decimal", value: line.qty ? String(line.qty).replace(".", ",") : "", "aria-label": "Quantité",
                    oninput: function (ev) { line.qty = Number(ev.target.value.replace(",", ".")) || 0; edited(false); }, onchange: function () { A.render(); } }), " " + (ing ? UNIT_LABELS[ing.packUnit] : "")),
                  h("span", { class: "num small" }, unitP != null && line.qty ? eur2(unitP * line.qty) : "—"),
                  h("button", { type: "button", class: "icon icon--danger", "aria-label": "Retirer la ligne", onclick: function () { x.recipe.splice(i, 1); if (!x.recipe.length) { delete x.portions; delete x.batchExtra; } edited(true); } }, "×"));
              }),
            h("div", { class: "toolbar" },
              m.ingredients.length ? button("+ Ingrédient", function () { m.products[r.key] = x; x.recipe.push({ ing: m.ingredients[0].id, qty: 0 }); edited(true); }, { cls: "btn--light btn--small" }) : null,
              hasRecipe ? button("Supprimer la recette", function () { x.recipe = []; delete x.portions; delete x.batchExtra; edited(true); }, { cls: "btn--light btn--small" }) : null))));
          return [main, editor];
        })))))
    ];
  };

  A.VIEWS.ingredients = function () {
    var title = "Ingrédients", sub = "Prix d'achat HT de ce qui entre dans les recettes. Changer un prix met à jour la marge de tous les produits qui l'utilisent.";
    var guard = marginsGuard(title, sub);
    if (guard) return guard;
    var m = G.margins;
    var uses = {};
    Object.keys(m.products).forEach(function (k) { (m.products[k].recipe || []).forEach(function (l) { (uses[l.ing] = uses[l.ing] || []).push(m.products[k].name); }); });
    function perBase(i) {
      var p = SM.unitPrice(i); if (p == null) return "—";
      var u = SM.UNITS[i.packUnit];
      return eur2(p * u.factor) + " / " + u.base;
    }
    var EXAMPLES = [
      { name: "Café en grains", packQty: 1000, packUnit: "g", packPrice: 24 }, { name: "Lait entier", packQty: 1000, packUnit: "ml", packPrice: 1.1 },
      { name: "Boisson avoine", packQty: 1000, packUnit: "ml", packPrice: 2.2 }, { name: "Matcha", packQty: 100, packUnit: "g", packPrice: 18 },
      { name: "Sirop", packQty: 700, packUnit: "ml", packPrice: 9 }, { name: "Thé en vrac", packQty: 100, packUnit: "g", packPrice: 12 },
      { name: "Gobelet et couvercle", packQty: 1, packUnit: "piece", packPrice: 0.15 }
    ];
    return [
      head(title, sub, button("+ Nouvel ingrédient", function () { m.ingredients.push({ id: "i" + Date.now().toString(36), name: "", packQty: 1000, packUnit: "g", packPrice: 0 }); edited(true); }, { cls: "btn--gold" })),
      saveBar(),
      h("div", { class: "card" }, m.ingredients.length ? h("div", { class: "table-wrap" }, h("table", { class: "data data--ings" },
        h("thead", null, h("tr", null, h("th", null, "Ingrédient"), h("th", null, "Achat (quantité)"), h("th", null, "Prix d'achat HT"), h("th", { class: "num" }, "Revient"), h("th", null, "Utilisé dans"), h("th"))),
        h("tbody", null, m.ingredients.map(function (i, n) {
          return h("tr", null,
            h("td", null, h("input", { value: i.name, maxlength: 60, placeholder: "Café en grains", "aria-label": "Nom", oninput: function (e) { i.name = e.target.value; edited(false); } })),
            h("td", null, h("div", { class: "inline-input" },
              h("input", { inputmode: "decimal", value: String(i.packQty).replace(".", ","), "aria-label": "Quantité achetée", style: "max-width:6rem", oninput: function (e) { i.packQty = Number(e.target.value.replace(",", ".")) || 0; edited(false); }, onchange: function () { A.render(); } }),
              h("select", { "aria-label": "Unité", onchange: function (e) { i.packUnit = e.target.value; edited(true); } }, Object.keys(UNIT_LABELS).map(function (u) { return h("option", { value: u, selected: u === i.packUnit }, UNIT_LABELS[u]); })))),
            h("td", null, h("div", { class: "inline-input" }, h("input", { inputmode: "decimal", value: String(i.packPrice).replace(".", ","), "aria-label": "Prix d'achat HT", style: "max-width:7rem", oninput: function (e) { i.packPrice = Number(e.target.value.replace(",", ".")) || 0; edited(false); }, onchange: function () { A.render(); } }), " €")),
            h("td", { class: "num" }, perBase(i)),
            h("td", { class: "small muted" }, uses[i.id] ? uses[i.id].join(", ") : "—"),
            h("td", null, h("button", { type: "button", class: "icon icon--danger", "aria-label": "Supprimer " + i.name, onclick: function () {
              if (uses[i.id] && !confirm("« " + i.name + " » est utilisé dans " + uses[i.id].length + " recette(s), qui seront retirées. Continuer ?")) return;
              m.ingredients.splice(n, 1);
              Object.keys(m.products).forEach(function (k) { m.products[k].recipe = (m.products[k].recipe || []).filter(function (l) { return l.ing !== i.id; }); });
              edited(true);
            } }, "×")));
        })))) : h("div", null, h("p", { class: "empty" }, "Aucun ingrédient."),
          h("div", { class: "toolbar" }, button("Partir d'une liste type (prix à ajuster)", function () {
            EXAMPLES.forEach(function (x, k) { m.ingredients.push(Object.assign({ id: "i" + Date.now().toString(36) + k }, x)); });
            edited(true);
          }))))
    ];
  };
})();
