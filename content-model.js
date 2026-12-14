/*
 * Modèle des contenus du site, partagé par la page publique (main.js), l'administration (/admin)
 * et l'API (api/admin) : heure de Paris, statut d'ouverture, validation, résumé des changements
 * et lecture / écriture de config.js. Aucune dépendance.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.CombrayModel = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var DAYS = ["lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"];
  var MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
  var ISO = /^\d{4}-\d{2}-\d{2}$/;
  var TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
  var PRICE = /^\d{1,3}(,\d{2})?$/;

  /* ── Dates, à l'heure de Paris ─────────────────────────── */

  /** Date (AAAA-MM-JJ) et minutes écoulées depuis minuit, à Paris. */
  function parisNow(date) {
    var parts = {};
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
    }).formatToParts(date || new Date()).forEach(function (p) { parts[p.type] = p.value; });
    return { date: parts.year + "-" + parts.month + "-" + parts.day, minutes: parseInt(parts.hour, 10) * 60 + parseInt(parts.minute, 10) };
  }
  function toUTC(iso) { var p = iso.split("-"); return Date.UTC(+p[0], +p[1] - 1, +p[2]); }
  function addDays(iso, n) { return new Date(toUTC(iso) + n * 864e5).toISOString().slice(0, 10); }
  function daysBetween(a, b) { return Math.round((toUTC(b) - toUTC(a)) / 864e5); }
  /** 0 = lundi … 6 = dimanche */
  function dayIndex(iso) { return (new Date(toUTC(iso)).getUTCDay() + 6) % 7; }
  function isRealDate(iso) { return ISO.test(iso) && new Date(toUTC(iso)).toISOString().slice(0, 10) === iso; }
  function minutesOf(t) { var p = t.split(":"); return +p[0] * 60 + +p[1]; }

  function formatTime(t) { var p = t.split(":"); return parseInt(p[0], 10) + "h" + (p[1] === "00" ? "" : p[1]); }
  /** « jeudi 18 décembre » (avec l'année si elle diffère de `ref`). */
  function formatDate(iso, ref, withDay) {
    var p = iso.split("-");
    var s = (withDay === false ? "" : DAYS[dayIndex(iso)] + " ") + (+p[2] === 1 ? "1er" : +p[2]) + " " + MONTHS[+p[1] - 1];
    if (!ref || ref.slice(0, 4) !== p[0]) s += " " + p[0];
    return s;
  }
  function formatRange(from, to, ref) {
    if (!to || to === from) return "le " + formatDate(from, ref);
    return "du " + formatDate(from, ref) + " au " + formatDate(to, ref);
  }

  /* ── Ouverture ─────────────────────────────────────────── */

  function closureOn(c, iso) {
    var list = c.closures || [];
    for (var i = 0; i < list.length; i++) if (list[i].from <= iso && iso <= (list[i].to || list[i].from)) return list[i];
    return null;
  }
  function weeklyHours(c, idx) {
    var day = DAYS[idx], list = c.hours || [];
    for (var i = 0; i < list.length; i++) if (list[i].days.indexOf(day) !== -1) return list[i];
    return null;
  }
  /** Créneau du jour, ou null si fermé (fermeture exceptionnelle comprise). */
  function hoursOn(c, iso) { return closureOn(c, iso) ? null : weeklyHours(c, dayIndex(iso)); }

  /** Statut à afficher : avant l'ouverture, ouvert jusqu'à…, fermé (et quand on rouvre). */
  function statusAt(c, date) {
    var now = parisNow(date);
    if (c.openingDate && now.date < c.openingDate) return { state: "soon", text: "Ouverture le " + formatDate(c.openingDate, now.date, false) };
    if (!(c.hours || []).length) return { state: "unknown", text: "Ouvert" };
    var today = hoursOn(c, now.date);
    if (today && now.minutes >= minutesOf(today.open) && now.minutes < minutesOf(today.close)) {
      return { state: "open", text: "Ouvert jusqu'à " + formatTime(today.close) };
    }
    var closure = closureOn(c, now.date);
    for (var i = 0; i < 60; i++) {
      var iso = addDays(now.date, i), h = hoursOn(c, iso);
      if (!h || (i === 0 && now.minutes >= minutesOf(h.open))) continue;
      var when = i === 0 ? "à " : i === 1 ? "demain à " : (i < 7 ? DAYS[dayIndex(iso)] : formatDate(iso, now.date)) + " à ";
      return { state: "closed", exceptional: !!closure, text: (closure ? "Fermé exceptionnellement" : "Fermé") + " · ouvre " + when + formatTime(h.open) };
    }
    return { state: "closed", exceptional: !!closure, text: closure ? "Fermé exceptionnellement" : "Fermé" };
  }

  function upcomingClosures(c, iso, within) {
    return (c.closures || []).filter(function (x) { return (x.to || x.from) >= iso && daysBetween(iso, x.from) <= (within || 60); })
      .sort(function (a, b) { return a.from < b.from ? -1 : 1; });
  }
  function upcomingEvents(c, iso) {
    return (c.events || []).filter(function (e) { return e.date >= iso; })
      .sort(function (a, b) { return (a.date + (a.time || "")) < (b.date + (b.time || "")) ? -1 : 1; });
  }
  function activeAnnouncement(c, iso) {
    var a = c.announcement;
    if (!a || !a.text) return null;
    if (a.from && iso < a.from) return null;
    if (a.until && iso > a.until) return null;
    return a;
  }

  /* ── Validation ────────────────────────────────────────── */

  var EMPTY = {
    openingDate: "", instagram: "", email: "", phone: "", hours: [], closures: [], announcement: null,
    menu: [], menuNotes: [], events: [], books: [], booksInfo: ""
  };

  /** Contrôle et normalise un contenu ; les champs inconnus sont ignorés. */
  function validate(input) {
    var errors = [];
    function fail(where, msg) { errors.push(where + " : " + msg); }
    function str(v, where, max, required) {
      if (v == null) v = "";
      if (typeof v !== "string") { fail(where, "texte attendu"); return ""; }
      v = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
      if (required && !v) fail(where, "obligatoire");
      if (v.length > max) fail(where, max + " caractères au maximum");
      return v;
    }
    function date(v, where, required) {
      v = str(v, where, 10, required);
      if (v && !isRealDate(v)) fail(where, "date invalide (AAAA-MM-JJ)");
      return v;
    }
    function time(v, where, required) {
      v = str(v, where, 5, required);
      if (v && !TIME.test(v)) fail(where, "heure invalide (HH:MM)");
      return v;
    }
    function url(v, where) {
      v = str(v, where, 300);
      if (v && !/^(https:\/\/|mailto:|#|\/)/.test(v)) fail(where, "lien invalide (https://…, mailto:… ou #section)");
      return v;
    }
    function list(v, where, max) {
      if (v == null) return [];
      if (!Array.isArray(v)) { fail(where, "liste attendue"); return []; }
      if (v.length > max) fail(where, max + " éléments au maximum");
      return v.slice(0, max);
    }
    function obj(v) { return v && typeof v === "object" && !Array.isArray(v) ? v : {}; }

    var c = obj(input), out = {};
    out.openingDate = date(c.openingDate, "Date d'ouverture");
    out.instagram = str(c.instagram, "Instagram", 30).replace(/^@/, "");
    if (out.instagram && !/^[A-Za-z0-9._]+$/.test(out.instagram)) fail("Instagram", "lettres, chiffres, points et _ uniquement");
    out.email = str(c.email, "E-mail", 120);
    if (out.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email)) fail("E-mail", "adresse invalide");
    out.phone = str(c.phone, "Téléphone", 25);
    if (out.phone && !/^\+?[\d .-]{8,}$/.test(out.phone)) fail("Téléphone", "numéro invalide");

    var seen = {};
    out.hours = list(c.hours, "Horaires", 7).map(function (h, i) {
      h = obj(h);
      var where = "Horaires, créneau " + (i + 1);
      var days = list(h.days, where, 7).map(function (d) { return typeof d === "string" ? d.toLowerCase() : ""; });
      days.forEach(function (d) {
        if (DAYS.indexOf(d) === -1) fail(where, "jour inconnu « " + d + " »");
        else if (seen[d]) fail(where, d + " apparaît deux fois");
        seen[d] = true;
      });
      if (!days.length) fail(where, "aucun jour");
      var o = time(h.open, where + ", ouverture", true), cl = time(h.close, where + ", fermeture", true);
      if (o && cl && TIME.test(o) && TIME.test(cl) && o >= cl) fail(where, "la fermeture doit suivre l'ouverture");
      return { days: DAYS.filter(function (d) { return days.indexOf(d) !== -1; }), open: o, close: cl };
    });

    out.closures = list(c.closures, "Fermetures exceptionnelles", 60).map(function (x, i) {
      x = obj(x);
      var where = "Fermeture " + (i + 1);
      var from = date(x.from, where + ", début", true), to = date(x.to, where + ", fin");
      if (from && to && to < from) fail(where, "la fin précède le début");
      var r = { from: from, to: to && to !== from ? to : "", label: str(x.label, where + ", motif", 80) };
      return r;
    }).sort(function (a, b) { return a.from < b.from ? -1 : 1; });

    if (c.announcement && (obj(c.announcement).text || "").trim()) {
      var a = obj(c.announcement);
      out.announcement = {
        text: str(a.text, "Annonce", 160, true), link: url(a.link, "Annonce, lien"), linkText: str(a.linkText, "Annonce, texte du lien", 40),
        from: date(a.from, "Annonce, début"), until: date(a.until, "Annonce, fin")
      };
      if (out.announcement.from && out.announcement.until && out.announcement.until < out.announcement.from) fail("Annonce", "la fin précède le début");
    } else out.announcement = null;

    out.menu = list(c.menu, "Carte", 20).map(function (g, i) {
      g = obj(g);
      var where = "Carte, rubrique " + (i + 1);
      var title = str(g.title, where + ", titre", 60, true);
      where = "Carte, « " + (title || "rubrique " + (i + 1)) + " »";
      return {
        title: title, sousTitre: str(g.sousTitre, where + ", sous-titre", 100), colonne: g.colonne === 2 || g.colonne === "2" ? 2 : 1,
        items: list(g.items, where, 40).map(function (it, j) {
          it = obj(it);
          var w = where + ", produit " + (j + 1);
          var price = str(it.price, w + ", prix", 8, true).replace(".", ",").replace(/\s*€$/, "");
          if (/^\d{1,3},\d$/.test(price)) price += "0";
          if (price && !PRICE.test(price)) fail(w, "prix invalide (ex. 4,50)");
          var item = { name: str(it.name, w + ", nom", 60, true), price: price };
          var d = str(it.description, w + ", description", 140);
          if (d) item.description = d;
          if (it.soldOut === true) item.soldOut = true;
          return item;
        })
      };
    });
    out.menuNotes = list(c.menuNotes, "Mentions de la carte", 8).map(function (n, i) { return str(n, "Mention " + (i + 1), 160); }).filter(Boolean);

    out.events = list(c.events, "Agenda", 60).map(function (e, i) {
      e = obj(e);
      var where = "Événement " + (i + 1);
      return {
        date: date(e.date, where + ", date", true), time: time(e.time, where + ", heure"), title: str(e.title, where + ", titre", 90, true),
        description: str(e.description, where + ", description", 400), link: url(e.link, where + ", lien")
      };
    }).sort(function (a, b) { return (a.date + a.time) < (b.date + b.time) ? -1 : 1; });

    out.books = list(c.books, "Coups de cœur", 12).map(function (b, i) {
      b = obj(b);
      var where = "Coup de cœur " + (i + 1);
      return { title: str(b.title, where + ", titre", 90, true), author: str(b.author, where + ", auteur", 60, true), note: str(b.note, where + ", mot du libraire", 280) };
    });
    out.booksInfo = str(c.booksInfo, "Modalités des livres", 400);

    return { ok: errors.length === 0, errors: errors, content: out };
  }

  /* ── Résumé des changements (journal et barre de publication) ── */

  function describeChanges(a, b) {
    a = a || EMPTY; b = b || EMPTY;
    var out = [];
    function same(x, y) { return JSON.stringify(x) === JSON.stringify(y); }
    function field(key, label, fmt) {
      if (same(a[key] || "", b[key] || "")) return;
      fmt = fmt || function (v) { return v ? "« " + v + " »" : "vide"; };
      out.push(label + " : " + fmt(a[key]) + " → " + fmt(b[key]));
    }
    field("openingDate", "Date d'ouverture");
    field("email", "E-mail"); field("phone", "Téléphone"); field("instagram", "Instagram");
    if (!same(a.hours, b.hours)) {
      DAYS.forEach(function (d, i) {
        var x = weeklyHours(a, i), y = weeklyHours(b, i);
        var fx = x ? formatTime(x.open) + "–" + formatTime(x.close) : "fermé", fy = y ? formatTime(y.open) + "–" + formatTime(y.close) : "fermé";
        if (fx !== fy) out.push("Horaires du " + d + " : " + fx + " → " + fy);
      });
    }
    keyed(a.closures, b.closures, function (x) { return x.from; }, function (x) { return "Fermeture exceptionnelle " + formatRange(x.from, x.to) + (x.label ? " (" + x.label + ")" : ""); });
    if (!same(a.announcement || null, b.announcement || null)) {
      out.push(!b.announcement ? "Annonce retirée" : !a.announcement ? "Annonce publiée : « " + b.announcement.text + " »" : "Annonce modifiée : « " + b.announcement.text + " »");
    }
    // Carte : produits ajoutés, retirés, prix, épuisés
    var before = items(a.menu), after = items(b.menu);
    Object.keys(after).forEach(function (k) {
      var x = before[k], y = after[k];
      if (!x) out.push("Carte : ajout de « " + y.name + " » (" + y.price + " €)");
      else {
        if (x.price !== y.price) out.push("Carte : « " + y.name + " » " + x.price + " € → " + y.price + " €");
        if (!!x.soldOut !== !!y.soldOut) out.push("Carte : « " + y.name + " » " + (y.soldOut ? "épuisé" : "de nouveau disponible"));
        if ((x.description || "") !== (y.description || "")) out.push("Carte : description de « " + y.name + " » modifiée");
      }
    });
    Object.keys(before).forEach(function (k) { if (!after[k]) out.push("Carte : retrait de « " + before[k].name + " »"); });
    var ta = (a.menu || []).map(function (g) { return g.title + "|" + (g.sousTitre || "") + "|" + g.colonne; });
    var tb = (b.menu || []).map(function (g) { return g.title + "|" + (g.sousTitre || "") + "|" + g.colonne; });
    if (!same(ta, tb)) out.push("Carte : rubriques modifiées ou réordonnées");
    else if (!same(Object.keys(before), Object.keys(after)) && Object.keys(before).length === Object.keys(after).length) out.push("Carte : produits réordonnés");
    if (!same(a.menuNotes, b.menuNotes)) out.push("Carte : mentions modifiées");
    keyed(a.events, b.events, function (e) { return e.date + " " + e.title; }, function (e) { return "Agenda : « " + e.title + " », " + formatDate(e.date); });
    keyed(a.books, b.books, function (x) { return x.title + " " + x.author; }, function (x) { return "Coup de cœur : « " + x.title + " », " + x.author; });
    field("booksInfo", "Modalités des livres", function (v) { return v ? "texte" : "vide"; });
    return out;

    function items(menu) {
      var map = {};
      (menu || []).forEach(function (g) { g.items.forEach(function (it) { map[g.title + "›" + it.name] = it; }); });
      return map;
    }
    function keyed(x, y, key, label) {
      var kx = {}, ky = {};
      (x || []).forEach(function (v) { kx[key(v)] = v; });
      (y || []).forEach(function (v) { ky[key(v)] = v; });
      Object.keys(ky).forEach(function (k) {
        if (!kx[k]) out.push(label(ky[k]) + " : ajout");
        else if (!same(kx[k], ky[k])) out.push(label(ky[k]) + " : modifié");
      });
      Object.keys(kx).forEach(function (k) { if (!ky[k]) out.push(label(kx[k]) + " : retrait"); });
    }
  }

  /* ── config.js ─────────────────────────────────────────── */

  var HEADER = [
    "/*",
    " * ─────────────────────────────────────────────────────────────",
    " *  COMBRAY — Contenus du site",
    " * ─────────────────────────────────────────────────────────────",
    " *  Ce fichier est écrit par l'administration : cafecombray.com/admin",
    " *  (carte, horaires, fermetures, agenda, annonce, livres, contact).",
    " *  En cas de modification à la main, garder un JSON valide",
    " *  (guillemets doubles, pas de virgule après le dernier élément).",
    " * ─────────────────────────────────────────────────────────────",
    " */"
  ].join("\n");

  function serialize(content) { return HEADER + "\nwindow.COMBRAY = " + JSON.stringify(content, null, 2) + ";\n"; }
  function parse(text) {
    var start = text.indexOf("window.COMBRAY = "), end = text.lastIndexOf("};");
    if (start === -1 || end === -1) throw new Error("config.js illisible : « window.COMBRAY = { … }; » introuvable.");
    return JSON.parse(text.slice(start + "window.COMBRAY = ".length, end + 1));
  }

  return {
    DAYS: DAYS, EMPTY: EMPTY, parisNow: parisNow, addDays: addDays, daysBetween: daysBetween, dayIndex: dayIndex,
    formatTime: formatTime, formatDate: formatDate, formatRange: formatRange, closureOn: closureOn, hoursOn: hoursOn,
    weeklyHours: weeklyHours, statusAt: statusAt, upcomingClosures: upcomingClosures, upcomingEvents: upcomingEvents,
    activeAnnouncement: activeAnnouncement, validate: validate, describeChanges: describeChanges, serialize: serialize, parse: parse
  };
});
