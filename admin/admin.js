/*
 * Administration du Café Combray.
 * Une page, sans dépendance : on modifie un brouillon des contenus du site, la barre du bas résume les changements,
 * « Publier » les envoie à /api/admin/content (commit dans le dépôt, puis mise en ligne par Vercel).
 */
(function () {
  "use strict";

  var M = window.CombrayModel;
  var DAYS = M.DAYS;
  var DRAFT_KEY = "combray-admin-draft";
  var NAME_KEY = "combray-admin-name";

  var TABS = [
    { id: "accueil", group: "", label: "Accueil" },
    { id: "ventes", group: "Gestion", label: "Ventes" },
    { id: "marges", group: "Gestion", label: "Marges" },
    { id: "ingredients", group: "Gestion", label: "Ingrédients" },
    { id: "carte", group: "Le café", label: "Carte" },
    { id: "horaires", group: "Le café", label: "Horaires & fermetures" },
    { id: "agenda", group: "Le café", label: "Agenda" },
    { id: "livres", group: "Le café", label: "Librairie" },
    { id: "annonce", group: "Communication", label: "Annonce" },
    { id: "contact", group: "Communication", label: "Contact & réseaux" },
    { id: "journal", group: "Outils", label: "Journal" }
  ];

  var S = {
    user: null, configured: true, content: null, version: null, mode: null, draft: null,
    journal: null, journalError: null, publishing: false, notice: null, liveTimer: null
  };

  /** Points d'extension, remplis par admin/gestion.js (ventes et marges). */
  var HOOKS = { todos: [], stats: [], counts: [], dirty: [], ready: [] };
  function hook(name) { var args = [].slice.call(arguments, 1); return HOOKS[name].map(function (f) { return f.apply(null, args); }); }

  /* ── Outils ─────────────────────────────────────────── */

  function h(tag, props) {
    var n = document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) {
      var v = props[k];
      if (v == null || v === false) return;
      if (k.slice(0, 2) === "on") n.addEventListener(k.slice(2), v);
      else if (k === "class") n.className = v;
      else if (k === "value" || k === "checked" || k === "disabled" || k === "selected") n[k] = v;
      else n.setAttribute(k, v === true ? "" : v);
    });
    for (var i = 2; i < arguments.length; i++) append(n, arguments[i]);
    return n;
  }
  function append(n, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c)) c.forEach(function (x) { append(n, x); });
    else n.append(c.nodeType ? c : String(c));
  }
  function clone(x) { return JSON.parse(JSON.stringify(x)); }
  function today() { return M.parisNow().date; }
  function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
  function plural(n, one, many) { return n + " " + (n > 1 ? many : one); }
  function move(list, i, d) { var j = i + d; if (j < 0 || j >= list.length) return; var t = list[i]; list[i] = list[j]; list[j] = t; }
  function when(iso) {
    var d = new Date(iso);
    return d.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris", weekday: "short", day: "numeric", month: "short" }) + " à " +
      d.toLocaleTimeString("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit" });
  }
  function ago(iso) {
    var min = Math.round((Date.now() - new Date(iso)) / 60000);
    if (min < 1) return "à l'instant";
    if (min < 60) return "il y a " + min + " min";
    if (min < 60 * 24) return "il y a " + Math.round(min / 60) + " h";
    return "il y a " + plural(Math.round(min / 1440), "jour", "jours");
  }

  function toast(text) {
    var t = h("div", { class: "toast", role: "status" }, text);
    document.body.append(t);
    setTimeout(function () { t.remove(); }, 4000);
  }

  async function api(method, url, body) {
    var res = await fetch(url, {
      method: method, credentials: "same-origin", cache: "no-store",
      headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined
    });
    var data = await res.json().catch(function () { return { error: "Réponse illisible du serveur (" + res.status + ")." }; });
    if (res.status === 401 && url.indexOf("/session") === -1) {
      S.user = null;
      renderLogin("Session expirée : reconnectez-vous. Votre brouillon est conservé sur cet appareil.");
    }
    if (!res.ok) throw Object.assign(new Error(data.error || "Erreur " + res.status), { errors: data.errors, conflict: data.conflict });
    return data;
  }

  /* ── Brouillon ──────────────────────────────────────── */

  function pending() {
    if (!S.draft || !S.content) return null;
    var normal = M.validate(S.draft).content;
    if (JSON.stringify(normal) === JSON.stringify(S.content)) return null;
    var changes = M.describeChanges(S.content, normal);
    return changes.length ? changes : ["Ordre ou mise en forme modifiés"];
  }

  function saveLocal() {
    try {
      if (pending()) localStorage.setItem(DRAFT_KEY, JSON.stringify({ base: S.version, draft: S.draft }));
      else localStorage.removeItem(DRAFT_KEY);
    } catch (e) { /* stockage indisponible : tant pis */ }
  }

  /** Après une saisie : brouillon gardé, barre et compteurs à jour ; `full` redessine la page. */
  function changed(full) {
    if (S.notice && S.notice.kind !== "progress") S.notice = null;
    saveLocal();
    if (full) render(); else renderChrome();
  }

  /* ── Champs liés au brouillon ───────────────────────── */

  function field(label, obj, key, o) {
    o = o || {};
    var control = h(o.multiline ? "textarea" : "input", {
      type: o.multiline ? null : o.type || "text", value: obj[key] == null ? "" : obj[key], placeholder: o.placeholder,
      maxlength: o.max, inputmode: o.inputmode, autocomplete: "off", "data-fid": o.fid,
      oninput: function (e) {
        obj[key] = e.target.value;
        if (o.after) o.after(e.target.value);
        changed(false);
      },
      onchange: o.rerender ? function () { render(); } : null
    });
    if (!label) { control.setAttribute("aria-label", o.aria || key); return control; }
    return h("label", null, label, control, o.hint && h("span", { class: "hint" }, o.hint));
  }

  function iconBtn(symbol, title, run, o) {
    o = o || {};
    return h("button", {
      type: "button", class: "icon" + (o.danger ? " icon--danger" : ""), title: title, "aria-label": title, disabled: o.disabled, "data-fid": o.fid,
      onclick: function () { run(); changed(true); }
    }, symbol);
  }
  function rowActions(list, i, fid, label) {
    return h("div", { class: "row-actions" },
      iconBtn("↑", "Monter " + label, function () { move(list, i, -1); }, { disabled: i === 0, fid: fid + "-up" }),
      iconBtn("↓", "Descendre " + label, function () { move(list, i, 1); }, { disabled: i === list.length - 1, fid: fid + "-down" }),
      iconBtn("×", "Supprimer " + label, function () { list.splice(i, 1); }, { danger: true }));
  }
  function button(label, run, o) {
    o = o || {};
    return h("button", { type: "button", class: "btn " + (o.cls || "btn--light"), disabled: o.disabled, onclick: run }, label);
  }

  /* ── À faire (Accueil et compteurs) ─────────────────── */

  function todos() {
    var d = S.draft, t = today(), out = [];
    var soldOut = [];
    d.menu.forEach(function (g) { g.items.forEach(function (it) { if (it.soldOut) soldOut.push(it); }); });
    if (soldOut.length) out.push({
      level: "warn", title: plural(soldOut.length, "produit épuisé", "produits épuisés") + " sur la carte",
      text: soldOut.map(function (it) { return it.name; }).join(", ") + ". Pensez à les remettre en vente dès qu'ils reviennent.",
      actions: [{ label: "Tout remettre en vente", run: function () { soldOut.forEach(function (it) { delete it.soldOut; }); } }, { label: "Ouvrir la carte", go: "carte" }]
    });
    var a = d.announcement;
    if (a && a.until && a.until < t) out.push({
      level: "warn", title: "L'annonce a expiré " + M.formatRange(a.until, null, t).replace(/^le /, "le "),
      text: "« " + a.text + " » n'est plus affichée sur le site.",
      actions: [{ label: "Retirer l'annonce", run: function () { d.announcement = null; } }, { label: "Prolonger", go: "annonce" }]
    });
    var past = d.events.filter(function (e) { return e.date < t; });
    if (past.length) out.push({
      level: "warn", title: plural(past.length, "événement passé", "événements passés") + " dans l'agenda",
      text: "Ils ne sont plus affichés sur le site, mais encombrent la liste.",
      actions: [{ label: "Les retirer", run: function () { d.events = d.events.filter(function (e) { return e.date >= t; }); } }]
    });
    var oldClosures = d.closures.filter(function (x) { return (x.to || x.from) < t; });
    if (oldClosures.length) out.push({
      level: "warn", title: plural(oldClosures.length, "fermeture exceptionnelle passée", "fermetures exceptionnelles passées"),
      text: "Elles peuvent être retirées de la liste.",
      actions: [{ label: "Les retirer", run: function () { d.closures = d.closures.filter(function (x) { return (x.to || x.from) >= t; }); } }]
    });
    M.upcomingClosures(d, t, 10).forEach(function (x) {
      var announced = M.activeAnnouncement(d, t) || (a && a.from && a.from <= x.from);
      out.push({
        level: "info", title: "Fermeture exceptionnelle " + M.formatRange(x.from, x.to, t) + (x.label ? " · " + x.label : ""),
        text: "Elle apparaît sous les horaires du site" + (announced ? "." : ". Prévenez aussi avec une annonce en haut de la page ?"),
        actions: announced ? [] : [{ label: "Créer l'annonce", run: function () { d.announcement = closureAnnouncement(x); }, go: "annonce" }]
      });
    });
    if (a && a.from && a.from > t) out.push({ level: "info", title: "Annonce programmée", text: "« " + a.text + " » s'affichera à partir du " + M.formatDate(a.from, t) + ".", actions: [{ label: "Voir", go: "annonce" }] });
    if (!M.upcomingEvents(d, t).length) out.push({
      level: "idea", title: "Aucun événement à venir", text: "La section « L'agenda » est masquée sur le site. Une lecture, une signature, un club de lecture ?",
      actions: [{ label: "Ajouter un événement", run: function () { d.events.push(newEvent()); }, go: "agenda" }]
    });
    if (!d.books.length) out.push({ level: "idea", title: "Pas encore de coups de cœur du libraire", text: "Quelques livres conseillés donnent envie de pousser la porte.", actions: [{ label: "Ajouter", go: "livres" }] });
    if (!d.booksInfo) out.push({ level: "idea", title: "Modalités des livres à préciser", text: "Le site indique encore « Prêt, achat et échange : les modalités seront précisées très bientôt ».", actions: [{ label: "Préciser", go: "livres" }] });
    if (!d.phone) out.push({ level: "idea", title: "Aucun téléphone affiché", text: "Utile pour les réservations de groupe ou les questions rapides.", actions: [{ label: "Ajouter", go: "contact" }] });
    hook("todos").forEach(function (list) { out = list.concat(out); });
    var order = { warn: 0, info: 1, idea: 2 };
    return out.sort(function (x, y) { return order[x.level] - order[y.level]; });
  }

  function counts() {
    var soldOut = 0;
    S.draft.menu.forEach(function (g) { g.items.forEach(function (it) { if (it.soldOut) soldOut++; }); });
    var out = { accueil: todos().filter(function (x) { return x.level === "warn"; }).length, carte: soldOut };
    hook("counts").forEach(function (c) { Object.keys(c).forEach(function (k) { out[k] = c[k]; }); });
    return out;
  }

  function closureAnnouncement(x) {
    var t = today();
    return { text: "Le café sera exceptionnellement fermé " + M.formatRange(x.from, x.to, t) + (x.label ? " (" + x.label + ")" : "") + ".", link: "#infos", linkText: "Nos horaires", from: M.addDays(x.from, -7) > t ? M.addDays(x.from, -7) : "", until: x.to || x.from };
  }
  function newEvent() { return { date: M.addDays(today(), 7), time: "19:00", title: "", description: "", link: "" }; }

  /* ── Navigation ─────────────────────────────────────── */

  function tab() {
    var id = location.hash.slice(1);
    return TABS.some(function (t) { return t.id === id; }) ? id : "accueil";
  }
  function go(id) {
    if (location.hash.slice(1) === id) render();
    else location.hash = id;
  }
  window.addEventListener("hashchange", function () { if (S.user && S.draft) { render(); window.scrollTo(0, 0); } });

  /* ── Mise en page ───────────────────────────────────── */

  function sidebar() {
    var current = tab(), c = counts();
    var groups = [];
    TABS.forEach(function (t) {
      var g = groups.filter(function (x) { return x.label === t.group; })[0];
      if (!g) groups.push(g = { label: t.group, tabs: [] });
      g.tabs.push(t);
    });
    var logout = h("button", { type: "button", class: "linklike", style: "background:none;border:0;padding:0;font:inherit;text-decoration:underline;cursor:pointer", onclick: logoutNow }, "Se déconnecter");
    return h("aside", { class: "side", id: "side" },
      h("a", { class: "brand", href: "/", target: "_blank", rel: "noopener", title: "Voir le site" }, h("img", { src: "../logo.svg", alt: "" }), h("div", null, h("b", null, "Café Combray"), h("span", null, "Administration"))),
      h("select", { "aria-label": "Section de l'administration", onchange: function (e) { go(e.target.value); } },
        groups.map(function (g) {
          var opts = g.tabs.map(function (t) { return h("option", { value: t.id, selected: t.id === current }, t.label + (c[t.id] ? " (" + c[t.id] + ")" : "")); });
          return g.label ? h("optgroup", { label: g.label }, opts) : opts;
        })),
      h("div", { class: "mobile-user" }, h("span", null, S.user.name), h("a", { href: "/", target: "_blank", rel: "noopener" }, "Voir le site")),
      h("nav", { class: "nav", "aria-label": "Sections de l'administration" },
        groups.map(function (g) {
          return h("div", { class: "nav__group" }, g.label && h("p", { class: "nav__label" }, g.label),
            g.tabs.map(function (t) {
              return h("a", { href: "#" + t.id, "aria-current": t.id === current ? "page" : null }, h("span", null, t.label), c[t.id] ? h("span", { class: "count" }, c[t.id]) : null);
            }));
        })),
      h("div", { class: "side__foot" },
        h("p", null, "Connecté : ", h("b", null, S.user.name)),
        S.mode === "local" && h("p", null, "Mode local : « Publier » écrit config.js sur cet ordinateur."),
        h("p", null, h("a", { href: "/", target: "_blank", rel: "noopener" }, "Voir le site")),
        logout));
  }

  function publishBar() {
    var changes = pending(), n = S.notice;
    if (!changes && !n) return h("div", { id: "publish" });
    var cls = "publish" + (n && n.kind === "ok" ? " publish--ok" : n && n.kind === "error" ? " publish--error" : "");
    var text = h("div", { class: "publish__text", role: "status" });
    if (n && (n.kind !== "ok" || !changes)) {
      text.append(h("b", null, n.text));
      if (n.errors && n.errors.length) text.append(h("ul", { style: "margin:.35rem 0 0;padding-left:1.1rem" }, n.errors.slice(0, 8).map(function (e) { return h("li", null, e); })));
    } else {
      text.append(h("b", null, plural(changes.length, "modification non publiée", "modifications non publiées")),
        h("details", null, h("summary", null, "Voir le détail"), h("ul", null, changes.map(function (c) { return h("li", null, c); }))));
    }
    var actions = [];
    if (n && n.conflict) actions.push(button("Recharger la dernière version", function () { reload(true); }, { cls: "btn--gold" }));
    if (changes) {
      actions.push(button("Annuler", function () {
        if (!confirm("Abandonner les modifications non publiées ?")) return;
        S.draft = clone(S.content); S.notice = null; saveLocal(); render();
      }));
      actions.push(button(S.publishing ? "Publication…" : "Publier", publish, { cls: "btn--gold", disabled: S.publishing }));
    } else if (n && n.kind !== "progress") {
      actions.push(button("Fermer", function () { S.notice = null; renderChrome(); }));
    }
    return h("div", { id: "publish", class: cls }, h("div", { class: "publish__in" }, text, actions));
  }

  function renderChrome() {
    var side = document.getElementById("side"), bar = document.getElementById("publish");
    if (side) side.replaceWith(sidebar());
    if (bar) bar.replaceWith(publishBar());
  }

  function render() {
    var app = document.getElementById("app");
    var active = document.activeElement && document.activeElement.getAttribute("data-fid");
    var y = window.scrollY;
    app.replaceChildren(h("div", { class: "shell" }, sidebar(), h("main", { class: "main", id: "main" }, h("div", { class: "page" }, VIEWS[tab()]()))), publishBar());
    window.scrollTo(0, y);
    if (active) { var el = app.querySelector('[data-fid="' + active + '"]'); if (el && !el.disabled) el.focus(); }
    document.title = TABS.filter(function (t) { return t.id === tab(); })[0].label + " | Administration Café Combray";
  }

  function head(title, sub, extra) {
    return h("div", { class: "page__head" }, h("div", null, h("h1", null, title), sub && h("p", null, sub)), extra);
  }

  /* ── Pages ──────────────────────────────────────────── */

  var VIEWS = {
    accueil: function () {
      var d = S.draft, t = today(), status = M.statusAt(d);
      var hours = M.hoursOn(d, t), closure = M.closureOn(d, t);
      var next = M.upcomingEvents(d, t)[0];
      var last = S.journal && S.journal[0];
      var list = todos();
      return [
        head("Bonjour " + S.user.name, cap(M.formatDate(t, t))),
        h("div", { class: "stats" },
          stat("En ce moment", h("span", null, h("span", { class: "dot" + (status.state === "open" ? "" : " dot--closed") }), status.text)),
          stat("Aujourd'hui", closure ? "Fermé" : hours ? M.formatTime(hours.open) + " – " + M.formatTime(hours.close) : "Fermé", closure ? "Fermeture exceptionnelle" + (closure.label ? " · " + closure.label : "") : null),
          stat("Prochain événement", next ? next.title || "Sans titre" : "Aucun", next ? cap(M.formatDate(next.date, t)) + (next.time ? " · " + M.formatTime(next.time) : "") : null),
          hook("stats").flat().map(function (x) { return stat(x.label, x.value, x.hint); }),
          stat("Dernière publication", last ? last.author : S.journalError ? "?" : S.journal ? "Aucune" : "…", last ? ago(last.date) : null)),
        h("div", { class: "card" }, h("h2", null, "À faire"),
          list.length ? h("ul", { class: "todo" }, list.map(todoRow)) : h("p", { class: "empty" }, "Rien à signaler : tout est à jour.")),
        h("div", { class: "grid2" },
          h("div", { class: "card" }, h("h2", null, "Actions rapides"),
            h("div", { class: "toolbar", style: "margin-top:0" },
              button("Fermer exceptionnellement aujourd'hui", function () {
                if (M.closureOn(d, t)) return toast("Une fermeture couvre déjà aujourd'hui.");
                d.closures.push({ from: t, to: "", label: "" });
                d.announcement = d.announcement || closureAnnouncement({ from: t, to: "", label: "" });
                changed(true); toast("Fermeture et annonce ajoutées au brouillon : publiez pour les mettre en ligne.");
              }),
              button("Marquer un produit épuisé", function () { go("carte"); }),
              button("Publier une annonce", function () { go("annonce"); }),
              button("Ajouter un événement", function () { d.events.push(newEvent()); changed(false); go("agenda"); }))),
          h("div", { class: "card" }, h("h2", null, "Les 7 prochains jours"), week()))
      ];

      function stat(label, value, hint) {
        return h("div", { class: "stat" }, h("div", { class: "stat__label" }, label), h("div", { class: "stat__value" }, value), hint && h("div", { class: "stat__hint" }, hint));
      }
      function todoRow(x) {
        return h("li", null,
          h("div", { class: "todo__text" }, h("b", null, h("span", { class: "tag tag--" + x.level }, x.level === "warn" ? "À faire" : x.level === "info" ? "Info" : "Idée"), x.title), h("span", { class: "muted small" }, x.text)),
          h("div", { class: "todo__actions" }, x.actions.map(function (a) {
            return button(a.label, function () { if (a.run) { a.run(); changed(!a.go); } if (a.go) go(a.go); }, { cls: "btn--light btn--small" });
          })));
      }
      function week() {
        var rows = [];
        for (var i = 0; i < 7; i++) {
          var iso = M.addDays(t, i), hh = M.hoursOn(d, iso), cl = M.closureOn(d, iso);
          var evs = d.events.filter(function (e) { return e.date === iso; });
          rows.push(h("li", null,
            h("div", { class: "todo__text" }, h("b", null, i === 0 ? "Aujourd'hui" : i === 1 ? "Demain" : cap(M.formatDate(iso, t))),
              h("span", { class: "muted small" }, cl ? "Fermeture exceptionnelle" + (cl.label ? " · " + cl.label : "") : hh ? M.formatTime(hh.open) + " – " + M.formatTime(hh.close) : "Fermé"),
              evs.map(function (e) { return h("span", { class: "small", style: "display:block" }, "• " + (e.time ? M.formatTime(e.time) + " · " : "") + (e.title || "Événement sans titre")); }))));
        }
        return h("ul", { class: "todo" }, rows);
      }
    },

    carte: function () {
      var d = S.draft;
      var all = [];
      d.menu.forEach(function (g) { g.items.forEach(function (it) { all.push(it); }); });
      return [
        head("Carte", "Rubriques, produits et prix. Un produit épuisé reste affiché, barré, avec la mention « Épuisé »."),
        all.length ? h("div", { class: "card" }, h("h2", null, "Épuisé aujourd'hui ?"),
          h("p", { class: "muted small" }, "Touchez un produit pour le marquer épuisé, touchez-le de nouveau quand il revient. Puis publiez."),
          h("div", null, all.map(function (it, k) {
            return h("button", { type: "button", class: "soldout-chip" + (it.soldOut ? " is-out" : ""), "aria-pressed": it.soldOut ? "true" : "false", "data-fid": "chip-" + k,
              onclick: function () { if (it.soldOut) delete it.soldOut; else it.soldOut = true; changed(true); } }, it.name || "Sans nom");
          }))) : null,
        d.menu.map(function (g, gi) {
          return h("div", { class: "card" },
            h("div", { class: "section-head" },
              field("Rubrique", g, "title", { max: 60 }),
              field("Sous-titre (facultatif)", g, "sousTitre", { max: 100 }),
              h("label", null, "Colonne", h("select", { onchange: function (e) { g.colonne = +e.target.value; changed(false); } },
                h("option", { value: "1", selected: g.colonne !== 2 }, "Gauche"), h("option", { value: "2", selected: g.colonne === 2 }, "Droite"))),
              rowActions(d.menu, gi, "g" + gi, "la rubrique « " + g.title + " »")),
            h("table", { class: "items" },
              h("thead", null, h("tr", null, h("th", null, "Produit"), h("th", null, "Prix (€)"), h("th", null, "Description"), h("th", { class: "c-out" }, "Épuisé"), h("th"))),
              h("tbody", null, g.items.map(function (it, ii) {
                var fid = "g" + gi + "i" + ii;
                return h("tr", { class: it.soldOut ? "is-out" : "" },
                  h("td", null, field(null, it, "name", { aria: "Nom du produit", max: 60, fid: fid + "n" })),
                  h("td", { class: "c-price" }, field(null, it, "price", { aria: "Prix en euros", max: 8, inputmode: "decimal", placeholder: "4,50", fid: fid + "p" })),
                  h("td", { class: "c-desc" }, field(null, it, "description", { aria: "Description", max: 140, placeholder: "Facultatif", fid: fid + "d" })),
                  h("td", { class: "c-out" }, h("label", { class: "check" }, h("input", { type: "checkbox", checked: !!it.soldOut, "data-fid": fid + "o",
                    onchange: function (e) { if (e.target.checked) it.soldOut = true; else delete it.soldOut; changed(true); } }), h("span", { class: "sr-only", style: "position:absolute;left:-9999px" }, "Épuisé"))),
                  h("td", null, rowActions(g.items, ii, fid, "« " + it.name + " »")));
              }))),
            h("div", { class: "toolbar" }, button("+ Ajouter un produit", function () { g.items.push({ name: "", price: "" }); changed(true); })));
        }),
        h("div", { class: "toolbar", style: "margin-bottom:1rem" }, button("+ Ajouter une rubrique", function () { d.menu.push({ title: "", sousTitre: "", colonne: 1, items: [{ name: "", price: "" }] }); changed(true); })),
        h("div", { class: "card" }, h("h2", null, "Mentions en bas de la carte"), h("p", { class: "muted small" }, "La première ligne est en gras (ex. remise à emporter)."),
          d.menuNotes.map(function (n, i) {
            return h("div", { class: "list-row", style: "grid-template-columns:1fr auto" },
              h("input", { value: n, maxlength: 160, "aria-label": "Mention " + (i + 1), oninput: function (e) { d.menuNotes[i] = e.target.value; changed(false); } }),
              rowActions(d.menuNotes, i, "note" + i, "la mention"));
          }),
          h("div", { class: "toolbar" }, button("+ Ajouter une mention", function () { d.menuNotes.push(""); changed(true); })))
      ];
    },

    horaires: function () {
      var d = S.draft, t = today();
      var perDay = DAYS.map(function (_, i) { var x = M.weeklyHours(d, i); return x ? { open: x.open, close: x.close } : null; });
      function save() {
        var groups = [];
        perDay.forEach(function (x, i) {
          if (!x) return;
          var g = groups.filter(function (y) { return y.open === x.open && y.close === x.close; })[0];
          if (g) g.days.push(DAYS[i]); else groups.push({ days: [DAYS[i]], open: x.open, close: x.close });
        });
        d.hours = groups;
      }
      var past = d.closures.filter(function (x) { return (x.to || x.from) < t; });
      return [
        head("Horaires & fermetures", "La semaine type, et les jours où le café ferme exceptionnellement (fêtes, congés, inventaire…)."),
        h("div", { class: "card" }, h("h2", null, "Semaine type"),
          h("table", { class: "week" }, h("tbody", null, DAYS.map(function (day, i) {
            var x = perDay[i];
            return h("tr", { class: x ? "" : "is-closed" },
              h("td", null, day),
              h("td", null, h("label", { class: "check" }, h("input", { type: "checkbox", checked: !!x, "data-fid": "day" + i, onchange: function (e) {
                var model = perDay.filter(Boolean)[0];
                perDay[i] = e.target.checked ? { open: model ? model.open : "09:00", close: model ? model.close : "18:00" } : null;
                save(); changed(true);
              } }), x ? "Ouvert" : "Fermé")),
              h("td", { class: "week__times" }, x && h("div", null,
                h("input", { type: "time", value: x.open, "aria-label": "Ouverture le " + day, oninput: function (e) { x.open = e.target.value; save(); changed(false); } }),
                h("span", { "aria-hidden": "true" }, "–"),
                h("input", { type: "time", value: x.close, "aria-label": "Fermeture le " + day, oninput: function (e) { x.close = e.target.value; save(); changed(false); } }))));
          })))),
        h("div", { class: "card" }, h("h2", null, "Fermetures exceptionnelles"),
          h("p", { class: "muted small" }, "Le site les annonce sous les horaires dans les 45 jours qui précèdent, et affiche « Fermé exceptionnellement » le jour même. Laissez la fin vide pour un seul jour."),
          d.closures.length ? h("div", null, d.closures.map(function (x, i) {
            var isPast = (x.to || x.from) < t;
            return h("div", { class: "list-row list-row--closure" + (isPast ? " is-past" : "") },
              field("Du", x, "from", { type: "date", rerender: true }),
              field("Au (facultatif)", x, "to", { type: "date", rerender: true }),
              field(isPast ? "Motif (passée)" : "Motif (facultatif)", x, "label", { max: 80, placeholder: "Fêtes de fin d'année, congés…" }),
              h("div", { class: "row-actions" }, iconBtn("×", "Supprimer la fermeture", function () { d.closures.splice(i, 1); }, { danger: true })));
          })) : h("p", { class: "empty" }, "Aucune fermeture exceptionnelle prévue."),
          h("div", { class: "toolbar" },
            button("+ Ajouter une fermeture", function () { d.closures.push({ from: M.addDays(t, 1), to: "", label: "" }); changed(true); }),
            button("Fermer aujourd'hui", function () { if (!M.closureOn(d, t)) d.closures.push({ from: t, to: "", label: "" }); changed(true); }),
            past.length ? button("Retirer les fermetures passées", function () { d.closures = d.closures.filter(function (x) { return (x.to || x.from) >= t; }); changed(true); }) : null)),
        h("div", { class: "card card--flat" }, h("h2", null, "Date d'ouverture"),
          field("Avant cette date, le site affiche « Ouverture le … »", d, "openingDate", { type: "date" }))
      ];
    },

    agenda: function () {
      var d = S.draft, t = today();
      d.events.sort(function (a, b) { return (a.date + a.time) < (b.date + b.time) ? -1 : 1; });
      var upcoming = d.events.filter(function (e) { return !e.date || e.date >= t; });
      var past = d.events.filter(function (e) { return e.date && e.date < t; });
      function entry(e) {
        var i = d.events.indexOf(e);
        return h("div", { class: "entry" },
          h("div", { class: "entry__head" }, h("span", { class: "entry__title" }, e.date ? cap(M.formatDate(e.date, t)) : "Date à choisir"),
            iconBtn("×", "Supprimer l'événement", function () { d.events.splice(i, 1); }, { danger: true })),
          h("div", { class: "fields fields--event" },
            field("Date", e, "date", { type: "date", rerender: true }),
            field("Heure", e, "time", { type: "time" }),
            field("Titre", e, "title", { max: 90, placeholder: "Rencontre avec…, club de lecture…" })),
          h("div", { class: "fields", style: "margin-top:.75rem" },
            field("Description (facultatif)", e, "description", { multiline: true, max: 400 }),
            field("Lien (facultatif)", e, "link", { max: 300, placeholder: "https://… (inscription, billetterie)" })));
      }
      return [
        head("Agenda", "Lectures, signatures, clubs de lecture. Les 6 prochains s'affichent dans « L'agenda » sur le site ; la section disparaît quand il est vide.",
          button("+ Nouvel événement", function () { d.events.push(newEvent()); changed(true); }, { cls: "btn--gold" })),
        h("div", { class: "card" }, h("h2", null, "À venir"), upcoming.length ? upcoming.map(entry) : h("p", { class: "empty" }, "Aucun événement à venir.")),
        past.length ? h("div", { class: "card card--flat" }, h("details", null, h("summary", null, plural(past.length, "événement passé", "événements passés")),
          h("div", { style: "margin-top:1rem" }, past.map(entry)),
          h("div", { class: "toolbar" }, button("Retirer les événements passés", function () { d.events = upcoming; changed(true); })))) : null
      ];
    },

    livres: function () {
      var d = S.draft;
      return [
        head("Librairie", "La section « Les livres » du site : comment fonctionnent les rayonnages, et les coups de cœur du libraire."),
        h("div", { class: "card" }, h("h2", null, "Prêt, achat, échange"),
          field("Texte affiché sous « Les livres »", d, "booksInfo", { multiline: true, max: 400, placeholder: "Ex. Les livres se lisent sur place. Tous sont à vendre : demandez au comptoir. Vous pouvez aussi déposer un livre et en emporter un autre.", hint: "Vide : le site garde « les modalités seront précisées très bientôt »." })),
        h("div", { class: "card" }, h("h2", null, "Coups de cœur du libraire"),
          d.books.length ? d.books.map(function (b, i) {
            return h("div", { class: "entry" },
              h("div", { class: "entry__head" }, h("span", { class: "entry__title" }, "Livre " + (i + 1)), rowActions(d.books, i, "b" + i, "ce livre")),
              h("div", { class: "fields fields--book" }, field("Titre", b, "title", { max: 90 }), field("Auteur", b, "author", { max: 60 })),
              h("div", { class: "fields", style: "margin-top:.75rem" }, field("Le mot du libraire (facultatif)", b, "note", { multiline: true, max: 280 })));
          }) : h("p", { class: "empty" }, "Aucun livre conseillé pour le moment."),
          h("div", { class: "toolbar" }, button("+ Ajouter un livre", function () { d.books.push({ title: "", author: "", note: "" }); changed(true); }, { disabled: d.books.length >= 12 })))
      ];
    },

    annonce: function () {
      var d = S.draft, t = today(), a = d.announcement;
      var nextClosure = M.upcomingClosures(d, t, 60)[0], nextEvent = M.upcomingEvents(d, t)[0];
      var templates = [
        nextClosure && { label: "Fermeture exceptionnelle", make: function () { return closureAnnouncement(nextClosure); } },
        nextEvent && { label: "Prochain événement", make: function () { return { text: (nextEvent.title || "Rencontre") + " : " + M.formatDate(nextEvent.date, t) + (nextEvent.time ? " à " + M.formatTime(nextEvent.time) : "") + ".", link: "#agenda", linkText: "Voir l'agenda", from: "", until: nextEvent.date }; } },
        { label: "Nouveauté à la carte", make: function () { return { text: "Nouveau à la carte : ", link: "#carte", linkText: "Voir la carte", from: "", until: "" }; } },
        { label: "Horaires des fêtes", make: function () { return { text: "Horaires des fêtes : ", link: "#infos", linkText: "Nos horaires", from: "", until: "" }; } },
        { label: "Texte libre", make: function () { return { text: "", link: "", linkText: "", from: "", until: "" }; } }
      ].filter(Boolean);
      if (!a) return [
        head("Annonce", "Un bandeau doré en haut du site, pour une information du moment."),
        h("div", { class: "card" }, h("p", { class: "empty" }, "Aucune annonce en ce moment."), h("h3", null, "Partir d'un modèle"),
          h("div", { class: "templates", style: "margin-top:.5rem" }, templates.map(function (x) { return button(x.label, function () { d.announcement = x.make(); changed(true); }); })))
      ];
      var state = !a.text ? "Écrivez le texte de l'annonce." : a.from && a.from > t ? "Programmée : visible à partir du " + M.formatDate(a.from, t) + "." :
        a.until && a.until < t ? "Expirée depuis le " + M.formatDate(a.until, t) + " : elle n'est plus visible." : "Visible sur le site" + (a.until ? " jusqu'au " + M.formatDate(a.until, t) + " inclus." : ", sans date de fin.");
      function preview() {
        var bar = h("div", { class: "preview__bar" }, a.text || "Votre annonce");
        if (a.link) { bar.append(" "); bar.append(h("a", { href: "#", onclick: function (e) { e.preventDefault(); } }, a.linkText || "En savoir plus")); }
        return h("div", { class: "preview", id: "preview" }, bar, h("div", { class: "preview__hero" }));
      }
      function refresh() { var p = document.getElementById("preview"); if (p) p.replaceWith(preview()); }
      return [
        head("Annonce", "Un bandeau doré en haut du site, pour une information du moment.",
          button("Retirer l'annonce", function () { d.announcement = null; changed(true); })),
        h("div", { class: "card" }, h("h2", null, "Aperçu"), preview(), h("p", { class: "small muted", style: "margin-top:.6rem" }, state)),
        h("div", { class: "card" },
          h("div", { class: "fields" },
            field("Texte", a, "text", { max: 160, multiline: true, after: refresh, hint: "160 caractères au maximum, une ou deux phrases." }),
            h("div", { class: "fields fields--2" },
              field("Lien (facultatif)", a, "link", { max: 300, placeholder: "#agenda, #carte, https://…", after: refresh }),
              field("Texte du lien", a, "linkText", { max: 40, placeholder: "En savoir plus", after: refresh })),
            h("div", { class: "fields fields--2" },
              field("Afficher à partir du (facultatif)", a, "from", { type: "date", rerender: true }),
              field("Jusqu'au (inclus, facultatif)", a, "until", { type: "date", rerender: true })))),
        h("div", { class: "card card--flat" }, h("h3", null, "Remplacer par un modèle"),
          h("div", { class: "templates", style: "margin-top:.5rem" }, templates.map(function (x) {
            return button(x.label, function () { if (!a.text || confirm("Remplacer l'annonce en cours ?")) { d.announcement = x.make(); changed(true); } }, { cls: "btn--light btn--small" });
          })))
      ];
    },

    contact: function () {
      var d = S.draft;
      return [
        head("Contact & réseaux", "Affichés dans « Infos pratiques » et en bas de page. Un champ vide masque l'élément."),
        h("div", { class: "card" }, h("div", { class: "fields" },
          field("E-mail", d, "email", { type: "email", max: 120, placeholder: "bonjour@cafecombray.com" }),
          field("Téléphone", d, "phone", { type: "tel", max: 25, placeholder: "01 23 45 67 89" }),
          field("Instagram (sans le @)", d, "instagram", { max: 30, placeholder: "cafecombray", hint: d.instagram ? "Lien : instagram.com/" + d.instagram.replace(/^@/, "") : null })))
      ];
    },

    journal: function () {
      if (!S.journal && !S.journalError) { loadJournal(); return [head("Journal"), h("p", { class: "muted" }, "Chargement…")]; }
      return [
        head("Journal", "Chaque publication, avec son auteur et le détail des changements. On peut reprendre une ancienne version pour la remettre en ligne.",
          button("Actualiser", function () { S.journal = null; S.journalError = null; render(); })),
        S.journalError ? h("div", { class: "alert alert--error" }, S.journalError) :
          h("div", { class: "card" }, S.journal.length ? h("ul", { class: "journal" }, S.journal.map(function (e, i) {
            return h("li", null,
              h("div", { class: "journal__when" }, h("span", { class: "journal__who" }, e.author), when(e.date), !e.viaAdmin && h("span", { style: "display:block" }, "modifié dans le dépôt")),
              h("ul", null, e.changes.slice(0, 12).map(function (c) { return h("li", null, c); }), e.changes.length > 12 && h("li", { class: "muted" }, "… et " + (e.changes.length - 12) + " autres")),
              h("div", null, i === 0 ? h("span", { class: "tag tag--info" }, "En ligne") : button("Reprendre cette version", function () { restore(e); }, { cls: "btn--light btn--small" })));
          })) : h("p", { class: "empty" }, "Aucune publication pour l'instant."))
      ];
    }
  };

  /* ── Actions serveur ────────────────────────────────── */

  async function loadJournal() {
    try { S.journal = (await api("GET", "/api/admin/journal")).entries; S.journalError = null; }
    catch (e) { S.journalError = "Journal indisponible : " + e.message; }
    if (S.user && S.draft) render();
  }

  async function restore(entry) {
    if (pending() && !confirm("Vos modifications non publiées seront remplacées. Continuer ?")) return;
    try {
      var r = await api("GET", "/api/admin/content?version=" + encodeURIComponent(entry.id));
      S.draft = r.content; S.notice = null; saveLocal();
      go("accueil");
      toast("Version du " + when(entry.date) + " chargée en brouillon : vérifiez, puis publiez pour la remettre en ligne.");
    } catch (e) { toast(e.message); }
  }

  async function publish() {
    var checked = M.validate(S.draft);
    if (!checked.ok) { S.notice = { kind: "error", text: "Quelques informations sont à corriger avant de publier :", errors: checked.errors }; renderChrome(); return; }
    S.publishing = true; renderChrome();
    try {
      var r = await api("PUT", "/api/admin/content", { content: checked.content, base: S.version });
      S.content = checked.content; S.version = r.version; S.draft = clone(S.content);
      saveLocal();
      if (r.unchanged) S.notice = { kind: "ok", text: "Rien de nouveau à publier." };
      else if (S.mode === "local") S.notice = { kind: "ok", text: "Enregistré dans config.js (mode local)." };
      else { S.notice = { kind: "progress", text: "Publié. Mise en ligne en cours, environ une minute…" }; watchLive(r.text); }
      S.journal = null; S.journalError = null; loadJournal();
    } catch (e) {
      S.notice = { kind: "error", text: e.message, errors: e.errors, conflict: e.conflict };
    } finally {
      S.publishing = false; render();
    }
  }

  /** Attend que Vercel serve le nouveau config.js. */
  function watchLive(text) {
    clearInterval(S.liveTimer);
    var tries = 0;
    S.liveTimer = setInterval(async function () {
      tries++;
      try {
        var live = await (await fetch("/config.js?v=" + Date.now(), { cache: "no-store" })).text();
        if (live === text) {
          clearInterval(S.liveTimer);
          S.notice = { kind: "ok", text: "En ligne ✓ Les changements sont visibles sur le site." };
          renderChrome();
          return;
        }
      } catch (e) { /* on réessaie */ }
      if (tries >= 36) {
        clearInterval(S.liveTimer);
        S.notice = { kind: "error", text: "La mise en ligne prend plus de temps que prévu. La publication est bien enregistrée ; vérifiez le déploiement sur Vercel." };
        renderChrome();
      }
    }, 5000);
  }

  async function reload(dropDraft) {
    if (dropDraft && pending() && !confirm("Recharger la version en ligne ? Vos modifications non publiées seront perdues.")) return;
    var r = await api("GET", "/api/admin/content");
    S.content = r.content; S.version = r.version; S.mode = r.mode;
    S.draft = clone(S.content); S.notice = null;
    if (!dropDraft) {
      try {
        var saved = JSON.parse(localStorage.getItem(DRAFT_KEY) || "null");
        if (saved && saved.base === S.version) { S.draft = M.validate(saved.draft).content; if (pending()) toast("Brouillon non publié restauré."); }
        else if (saved) localStorage.removeItem(DRAFT_KEY);
      } catch (e) { /* brouillon illisible : ignoré */ }
    }
    saveLocal();
    render();
  }

  async function logoutNow() {
    if (hook("dirty").some(Boolean) && !confirm("Les coûts modifiés ne sont pas enregistrés et seront perdus. Se déconnecter ?")) return;
    if (pending() && !confirm("Des modifications ne sont pas publiées. Elles restent en brouillon sur cet appareil. Se déconnecter ?")) return;
    await api("DELETE", "/api/admin/session").catch(function () {});
    S.user = null; renderLogin();
  }

  function renderLogin(message) {
    var name = h("input", { name: "name", autocomplete: "given-name", required: true, maxlength: 30, value: localStorage.getItem(NAME_KEY) || "" });
    var pass = h("input", { name: "password", type: "password", autocomplete: "current-password", required: true });
    var err = h("div", { class: "alert alert--error", role: "alert", hidden: !message && S.configured }, message || (!S.configured ? "Administration non configurée : définissez ADMIN_PASSWORD (12 caractères au moins) dans les variables d'environnement Vercel." : ""));
    var submit = h("button", { class: "btn btn--gold", type: "submit" }, "Se connecter");
    var form = h("form", {
      onsubmit: async function (e) {
        e.preventDefault();
        submit.disabled = true; submit.textContent = "Connexion…"; err.hidden = true;
        try {
          var r = await api("POST", "/api/admin/session", { name: name.value, password: pass.value });
          localStorage.setItem(NAME_KEY, r.user.name);
          S.user = r.user;
          await reload(false);
          loadJournal();
          hook("ready");
        } catch (ex) {
          err.textContent = ex.message; err.hidden = false; submit.disabled = false; submit.textContent = "Se connecter"; pass.select();
        }
      }
    },
      h("div", { class: "login__brand" }, h("img", { src: "../logo.svg", alt: "" }), h("h1", null, "Café Combray"), h("p", null, "Administration du site")),
      err,
      h("label", null, "Votre prénom", name, h("span", { class: "hint" }, "Il signe vos modifications dans le journal.")),
      h("label", null, "Mot de passe de l'équipe", pass),
      submit);
    document.getElementById("app").replaceChildren(h("div", { class: "login" }, form));
    (name.value ? pass : name).focus();
  }

  window.addEventListener("beforeunload", function (e) { if (pending() || hook("dirty").some(Boolean)) { e.preventDefault(); e.returnValue = ""; } });

  window.CombrayAdmin = {
    S: S, HOOKS: HOOKS, VIEWS: VIEWS, h: h, button: button, head: head, api: api, render: render, go: go, toast: toast,
    today: today, cap: cap, plural: plural, ago: ago, tab: tab
  };

  (async function start() {
    try {
      var s = await api("GET", "/api/admin/session");
      S.configured = s.configured;
      if (!s.user) return renderLogin();
      S.user = s.user;
      await reload(false);
      loadJournal();
      hook("ready");
    } catch (e) {
      document.getElementById("app").replaceChildren(h("div", { class: "login" }, h("div", { class: "alert alert--error" }, "Administration indisponible : " + e.message)));
    }
  })();
})();
