"use strict";
// node --test tests/
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const M = require("../content-model.js");

const base = () => ({
  ...M.EMPTY, openingDate: "2026-10-13",
  hours: [{ days: ["mardi", "mercredi", "jeudi", "vendredi"], open: "09:00", close: "17:30" }, { days: ["samedi", "dimanche"], open: "10:00", close: "18:00" }],
  menu: [{ title: "Cafés", colonne: 1, items: [{ name: "Latte", price: "4,80" }] }],
});
// 15 décembre 2026 : un mardi. Heures données en UTC (Paris = UTC+1 en hiver).
const at = (iso, hhmm) => new Date(iso + "T" + hhmm + ":00Z");

test("config.js du dépôt : lisible et valide", () => {
  const c = M.parse(fs.readFileSync(path.join(__dirname, "..", "config.js"), "utf8"));
  const r = M.validate(c);
  assert.deepEqual(r.errors, []);
  assert.equal(M.serialize(r.content), fs.readFileSync(path.join(__dirname, "..", "config.js"), "utf8"));
});

test("statut : avant l'ouverture, ouvert, fermé, fermeture exceptionnelle", () => {
  const c = base();
  assert.equal(M.statusAt(c, at("2026-10-01", "10:00")).text, "Ouverture le 13 octobre");
  assert.equal(M.statusAt(c, at("2026-12-15", "09:00")).text, "Ouvert jusqu'à 17h30");           // mardi 10h à Paris
  assert.equal(M.statusAt(c, at("2026-12-15", "07:00")).text, "Fermé · ouvre à 9h");             // mardi 8h
  assert.equal(M.statusAt(c, at("2026-12-15", "17:00")).text, "Fermé · ouvre demain à 9h");      // mardi 18h
  assert.equal(M.statusAt(c, at("2026-12-13", "18:00")).text, "Fermé · ouvre mardi à 9h");       // dimanche 19h
  c.closures = [{ from: "2026-12-15", to: "2026-12-16", label: "" }];
  const s = M.statusAt(c, at("2026-12-15", "09:00"));
  assert.equal(s.text, "Fermé exceptionnellement · ouvre jeudi à 9h");
  assert.equal(s.exceptional, true);
});

test("validation : prix, heures, dates, liens", () => {
  const c = base();
  c.menu[0].items.push({ name: "Mocha", price: "5.2" }, { name: "", price: "abc" });
  c.hours.push({ days: ["mardi"], open: "18:00", close: "09:00" });
  c.closures = [{ from: "2026-02-30" }];
  c.announcement = { text: "Hello", link: "javascript:alert(1)" };
  const r = M.validate(c);
  assert.equal(r.content.menu[0].items[1].price, "5,20");
  const all = r.errors.join("\n");
  for (const bit of ["produit 3, nom : obligatoire", "prix invalide", "mardi apparaît deux fois", "la fermeture doit suivre", "date invalide", "lien invalide"]) {
    assert.match(all, new RegExp(bit));
  }
});

test("validation : champs inconnus ignorés, annonce vide retirée, épuisé conservé", () => {
  const c = base();
  c.evil = "<script>";
  c.announcement = { text: "   " };
  c.menu[0].items[0].soldOut = true;
  const r = M.validate(c);
  assert.ok(r.ok, r.errors.join());
  assert.equal(r.content.evil, undefined);
  assert.equal(r.content.announcement, null);
  assert.equal(r.content.menu[0].items[0].soldOut, true);
});

test("résumé des changements pour le journal", () => {
  const a = M.validate(base()).content;
  const b = JSON.parse(JSON.stringify(a));
  b.menu[0].items[0].price = "5,00";
  b.menu[0].items[0].soldOut = true;
  b.menu[0].items.push({ name: "Mocha", price: "5,20" });
  b.hours[0].days = ["mardi", "mercredi", "jeudi"];
  b.events = [{ date: "2026-12-18", time: "19:00", title: "Club de lecture", description: "", link: "" }];
  assert.deepEqual(M.describeChanges(a, b), [
    "Horaires du vendredi : 9h–17h30 → fermé",
    "Carte : « Latte » 4,80 € → 5,00 €",
    "Carte : « Latte » épuisé",
    "Carte : ajout de « Mocha » (5,20 €)",
    "Agenda : « Club de lecture », vendredi 18 décembre 2026 : ajout",
  ]);
  assert.deepEqual(M.describeChanges(a, a), []);
});

test("annonce : dates de début et de fin incluses", () => {
  const c = { announcement: { text: "Fermé à Noël", from: "2026-12-18", until: "2026-12-25" } };
  assert.equal(M.activeAnnouncement(c, "2026-12-17"), null);
  assert.ok(M.activeAnnouncement(c, "2026-12-18"));
  assert.ok(M.activeAnnouncement(c, "2026-12-25"));
  assert.equal(M.activeAnnouncement(c, "2026-12-26"), null);
});
