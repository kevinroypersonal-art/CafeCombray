"use strict";
// Ventes et marges : calculs, synchronisation SumUp (faux SumUp, données en local) et appels à Supabase (REST simulé).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const S = require("../sales-model.js");

test("agrégation des encaissements à l'heure de Paris, remboursements déduits", () => {
  const days = S.paymentDays([
    { ts: Date.parse("2026-12-14T22:30:00Z"), amount: 10, refunded: 0, status: "SUCCESSFUL", type: "POS" }, // 23 h 30 à Paris
    { ts: Date.parse("2026-12-14T23:10:00Z"), amount: 5, refunded: 2, status: "SUCCESSFUL", type: "CASH" },  // 0 h 10 le 15
    { ts: Date.parse("2026-12-14T10:00:00Z"), amount: 99, refunded: 0, status: "FAILED", type: "POS" },
  ]);
  assert.deepEqual(days["2026-12-14"], { ca: 1000, refunds: 0, tickets: 1, hours: { 23: [1000, 1] }, types: { POS: 1000 } });
  assert.deepEqual(days["2026-12-15"], { ca: 300, refunds: 200, tickets: 1, hours: { 0: [300, 1] }, types: { CASH: 300 } });
});

test("coût par recette, marge et coût matière", () => {
  const margins = S.validateMargins({
    vat: 10,
    ingredients: [{ id: "cafe", name: "Café", packQty: 1000, packUnit: "g", packPrice: 24 }, { id: "lait", name: "Lait", packQty: 1000, packUnit: "ml", packPrice: 1.1 }],
    products: { latte: { name: "Latte", recipe: [{ ing: "cafe", qty: 18 }, { ing: "lait", qty: 200 }] }, mocha: { name: "Mocha", cost: "1,10" } },
  });
  assert.ok(margins.ok, margins.errors.join());
  const m = margins.margins;
  assert.equal(Math.round(S.costOf(m.products.latte, m.ingredients) * 1000), 652); // 0,432 + 0,22
  const rows = S.marginRows([{ key: "latte", name: "Latte", qty: 10, ttc: 5000, ht: 4545 }, { key: "mocha", name: "Mocha", qty: 2, ttc: 1040, ht: 945 }, { key: "the", name: "Thé", qty: 1, ttc: 380, ht: 345 }], m);
  assert.equal(rows[0].margin, 4545 - 652); // 0,652 € × 10 = 652 centimes
  assert.equal(S.foodCostLevel(rows[0].foodCost), "good");
  assert.equal(rows[1].cost, 1.1);
  assert.equal(rows[2].cost, null);
  const t = S.marginTotals(rows);
  assert.equal(t.missing, 1);
  assert.equal(t.coveredHt, 4545 + 945);
});

test("validation des marges : recettes vers des ingrédients inconnus retirées, valeurs invalides signalées", () => {
  const r = S.validateMargins({ vat: 55, ingredients: [{ id: "x", name: "", packQty: 0, packPrice: -1 }], products: { a: { name: "A", recipe: [{ ing: "nope", qty: 1 }] }, b: { name: "B", cost: "abc" } } });
  assert.equal(r.ok, false);
  assert.equal(r.margins.vat, 10);
  assert.deepEqual(r.margins.products, {});
  assert.equal(r.errors.length, 5);
});

function withLocalData() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "combray-"));
  process.env.COMBRAY_DATA_DIR = dir;
  delete process.env.SUPABASE_URL; delete process.env.VERCEL;
  for (const k of Object.keys(require.cache)) if (/api[\\/]_lib/.test(k)) delete require.cache[k];
  return dir;
}

test("synchronisation par petits morceaux = synchronisation d'un coup (faux SumUp)", async () => {
  globalThis.__sumupFetch = require("../scripts/fake-sumup.js").fakeFetch;
  process.env.SUMUP_HISTORY_DAYS = "20";
  const totals = [];
  for (const budgetMs of [60000, 1]) {
    withLocalData();
    const sync = require("../api/_lib/sync.js");
    let r, n = 0;
    do { r = await sync.runSync({ budgetMs }); n++; } while (!r.done && n < 400);
    assert.ok(r.done);
    const today = S.parisSlot(Date.now()).day, from = S.addDays(today, -19);
    const s = S.summarize(await sync.readDays(from, today), from, today);
    const productTtc = s.productList.reduce((a, p) => a + p.ttc, 0);
    assert.equal(productTtc, s.ca, "le détail produits correspond aux encaissements");
    assert.equal(s.productDays, 20);
    assert.equal(s.detailDays, 20);
    assert.equal(s.detail.sales, s.tickets, "une vente par paiement dans le faux SumUp");
    assert.equal(Object.values(s.detail.vat).reduce((a, v) => a + v.ttc, 0), s.ca, "TVA par taux = encaissé");
    totals.push(JSON.stringify([s.ca, s.detail]));
    if (budgetMs === 1) {
      assert.ok(n > 10, "plusieurs morceaux");
      // Un état d'avant le détail par vente fait tout relire.
      const ds = require("../api/_lib/datastore.js"), st = await ds.getDoc("sumup-etat");
      await ds.putDoc("sumup-etat", { ...st.data, salesSchema: 1 }, st.version, "test");
      await ds.saveDays([{ day: from, products: null, detail: null }]);
      do { r = await sync.runSync({ budgetMs: 60000 }); } while (!r.done);
      assert.ok((await sync.readDays(from, from))[from].detail, "historique relu");
    }
  }
  assert.equal(totals[0], totals[1]);
  delete globalThis.__sumupFetch;
});

test("Supabase : lecture, écriture par colonnes et verrou optimiste des documents", async () => {
  withLocalData();
  process.env.SUPABASE_URL = "https://exemple.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service";
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || "GET", prefer: init.headers.Prefer, body: init.body && JSON.parse(init.body), key: init.headers.apikey });
    if (url.includes("admin_docs?select")) return new Response(JSON.stringify([{ data: { vat: 10 }, version: 3 }]), { status: 200 });
    if (init.method === "PATCH") return new Response(url.includes("version=eq.3") ? JSON.stringify([{ version: 4 }]) : "[]", { status: 200 });
    if (url.includes("sales_days?select")) return new Response(JSON.stringify([{ day: "2026-12-12", ca: 100, refunds: 0, tickets: 1, hours: {}, types: {}, products: null }]), { status: 200 });
    return new Response("", { status: 201 });
  };
  try {
    const ds = require("../api/_lib/datastore.js");
    assert.equal(ds.mode(), "supabase");
    assert.deepEqual(await ds.getDoc("marges"), { data: { vat: 10 }, version: 3 });
    assert.equal(await ds.putDoc("marges", { vat: 5.5 }, 3, "Marie"), 4);
    await assert.rejects(ds.putDoc("marges", { vat: 5.5 }, 2, "Marie"), e => e.status === 409);
    assert.deepEqual(await ds.getDays("2026-12-01", "2026-12-31"), { "2026-12-12": { ca: 100, refunds: 0, tickets: 1, hours: {}, types: {} } });
    await ds.saveDays([{ day: "2026-12-12", products: {} }]);
    const upsert = calls.at(-1);
    assert.match(upsert.url, /sales_days\?on_conflict=day$/);
    assert.match(upsert.prefer, /merge-duplicates/);
    assert.deepEqual(upsert.body, [{ day: "2026-12-12", products: {} }]);
    assert.ok(calls.every(c => c.key === "service"));
  } finally {
    globalThis.fetch = real;
    delete process.env.SUPABASE_URL; delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  }
});

test("SumUp : lecture d'une vente dans la forme réelle de l'API sales", () => {
  const { normalizeSale } = require("../api/_lib/sumup.js");
  const sale = normalizeSale({
    id: "s1", currency: { code: "EUR", scale: 2 }, state: "CLOSED", created_at: "2026-12-12T09:15:00Z",
    items: [
      { type: "CATALOG", name: " Latte ", quantity: 2, categories: [{ id: "c1", name: "Cafés" }], modifiers: [{ name: "Avoine", unit_amount: 60 }],
        price: { unit_amount: 500, total_gross_amount: 1120, total_net_amount: 1018, total_gross_amount_final: 1020, total_net_amount_final: 927, taxes_final: [{ percentage: 10000 }] } },
      { type: "CUSTOM", name: "", quantity: 1, price: { unit_amount: 250, total_gross_amount: 250, total_net_amount: 237, taxes: [{ percentage: 5500 }] } },
    ],
  });
  assert.equal(sale.ts, Date.parse("2026-12-12T09:15:00Z"));
  assert.deepEqual(sale.items, [
    { name: "Latte", qty: 2, cat: "Cafés", custom: false, ttc: 10.2, ht: 9.27, base: 10, vat: 0.1 },
    { name: "Montant libre", qty: 1, cat: "Montant libre", custom: true, ttc: 2.5, ht: 2.37, base: 2.5, vat: 0.055 },
  ]);
  assert.equal(normalizeSale({ state: "CANCELLED", created_at: "2026-12-12T09:15:00Z", items: [] }), null);
  assert.equal(normalizeSale({ state: "OPEN", created_at: "2026-12-12T09:15:00Z", items: [] }), null);
  const odd = normalizeSale({ state: "CLOSED", created_at: "2026-12-12T09:15:00Z", items: [{ type: "CATALOG", name: "X", quantity: 1, categories: [{ name: "Cafés|Pâtisseries" }], price: { total_gross_amount: 100, total_net_amount: 91 } }] });
  assert.equal(odd.items[0].cat, "Cafés/Pâtisseries"); // « | » réservé aux combinaisons de catégories
  const products = {};
  S.addItems(products, sale.items, 0.1);
  const latte = Object.values(products).find(p => p.name === "Latte");
  assert.equal(latte.ttc, 1020); assert.equal(latte.ht, 927); assert.equal(latte.qty, 2);
  assert.equal(latte.base / latte.baseQty, 500); // prix catalogue, sans le supplément
});

test("familles, ventes associées et TVA par taux", () => {
  const detail = S.emptyDetail();
  const coffee = { name: "Latte", qty: 1, ttc: 5, ht: 4.55, vat: 0.1, cat: "Cafés" };
  const roll = { name: "Cinnamon Roll", qty: 1, ttc: 4, ht: 3.79, vat: 0.055, cat: "Pâtisseries & Granola" };
  const book = { name: "Du côté de chez Swann", qty: 1, ttc: 9.5, ht: 9, vat: 0.055, cat: "Librairie" };
  S.addSale(detail, [coffee, roll], 0.1);
  S.addSale(detail, [coffee], 0.1);
  S.addSale(detail, [coffee, book, { ...coffee, name: "Matcha", cat: "Matcha" }], 0.1);
  assert.equal(detail.sales, 3); assert.equal(detail.items, 6);
  assert.deepEqual(detail.vat["5.5"], { ht: 1279, ttc: 1350 });
  assert.equal(S.attach(detail, {}, "boissons", "cuisine"), 1);
  // Plusieurs catégories d'une même famille dans un ticket : la vente ne compte qu'une fois.
  const d2 = S.emptyDetail();
  S.addSale(d2, [coffee, { ...coffee, cat: "Matcha" }, roll, { ...roll, cat: "Salés" }], 0.1);
  assert.equal(S.attach(d2, {}, "boissons", "cuisine"), 1);
  assert.equal(S.salesWith(d2, {}, "boissons"), 1);
  for (const [cat, fam] of [["Gâteaux", "cuisine"], ["Cadeaux", "autre"], ["Nouveautés", "autre"], ["Thés & chocolat", "boissons"], ["Eaux & jus", "boissons"], ["Pâtisseries & Granola", "cuisine"]]) {
    assert.equal(S.guessFamily(cat), fam, cat);
  }
  assert.equal(S.salesWith(detail, {}, "livres"), 1);
  assert.equal(S.familyOf("Librairie", {}), "livres");
  assert.equal(S.familyOf("Librairie", { Librairie: "autre" }), "autre");
  // Seuils par famille : 68 % de coût est normal pour un livre, élevé pour une boisson.
  assert.equal(S.foodCostLevel(0.68, "livres"), "ok");
  assert.equal(S.foodCostLevel(0.68, "boissons"), "high");
  const rows = S.marginRows([
    { key: "latte", name: "Latte", cat: "Cafés", qty: 10, ttc: 5000, ht: 4545 },
    { key: "swann", name: "Swann", cat: "Librairie", qty: 2, ttc: 1900, ht: 1800 },
  ], { products: { latte: { name: "Latte", cost: 0.8 }, swann: { name: "Swann", cost: 6.1 } } });
  const fams = S.familyRows(rows, {});
  assert.deepEqual(fams.map(f => [f.id, f.ht, f.margin]), [["boissons", 4545, 3745], ["livres", 1800, 580]]);
  const m = S.validateMargins({ vat: 10, fixedMonthly: "4 500".replace(" ", ""), families: { Librairie: "livres", X: "inconnue" } });
  assert.equal(m.margins.fixedMonthly, 4500); assert.deepEqual(m.margins.families, { Librairie: "livres" });
});

test("Pâtisserie maison : coût unitaire par portion, sans changer les recettes historiques",()=>{
  const input={vat:10,ingredients:[{id:"oeufs",name:"Œufs",packUnit:"piece",packQty:12,packPrice:3.60}],
    products:{cake:{name:"Cake",recipe:[{ing:"oeufs",qty:4}],portions:8}}};
  const {margins,ok}=S.validateMargins(input);
  assert.ok(ok);
  assert.equal(S.costOf(margins.products.cake,margins.ingredients),0.15);
  delete input.products.cake.portions;
  assert.equal(S.costOf(input.products.cake,input.ingredients),1.2);
  for(const portions of [0,1.5,-1]){
    input.products.cake.portions=portions;
    assert.equal(S.validateMargins(input).ok,false);
    assert.equal(S.costOf(input.products.cake,input.ingredients),null);
  }
});

test("Pâtisserie SumUp : pondérer les recettes sans créer de ventes ni changer le CA", () => {
  const input = { vat:10, pastryMix:50, ingredients:[{id:"f",name:"Farine",packQty:1000,packPrice:2,packUnit:"g"}],
    products:{
      cookie:{name:"Cookie chocolat",recipe:[{ing:"f",qty:500}],portions:4,batchExtra:1,
        estimate:{ttc:5,ht:4.5,source:"Estimation"}},
      roll:{name:"Cinnamon roll",cost:1.5}
    }};
  const {ok,margins:m} = S.validateMargins(input);
  assert.ok(ok);
  assert.deepEqual(S.validateMargins(m).margins,m);
  const items = [{key:"patisserie",qty:10,ttc:4900,ht:4455},{key:"cookie chocolat",qty:0,ttc:0,ht:0}];
  const rows = () => S.marginRows(items,m);
  assert.equal(rows()[0].estimatedMix,true);
  assert.equal(rows()[0].cost,1);
  assert.equal(rows()[1].unitMargin,4);
  assert.equal(rows()[1].estimatedPrice,true);
  assert.equal(S.marginTotals(rows()).margin,3455);
  assert.equal(S.marginTotals(rows()).ht,4455);
  const actual = S.marginRows([{key:"cookie chocolat",qty:2,ttc:800,ht:700}],m)[0];
  assert.equal(actual.unitHt,3.5);
  assert.equal(actual.unitMargin,3);
  m.pastryMix = 75;
  assert.equal(rows()[0].cost,.75);
  m.ingredients[0].packPrice = 6;
  assert.equal(rows()[0].cost,1.125);
  delete m.products["cinnamon roll"];
  assert.equal(rows()[0].cost,null);
  m.pastryMix = 100;
  assert.equal(rows()[0].cost,1);
  m.pastryMix = 0;
  assert.equal(rows()[0].cost,null);
  m.products.patisserie = {cost:2};
  assert.equal(rows()[0].cost,2);
  assert.ok(!rows()[0].estimatedMix);
  delete m.products.patisserie;
  delete m.pastryMix;
  assert.equal(rows()[0].cost,null);
  for (const pastryMix of [101,-1,1.5,"50"]) assert.ok(!S.validateMargins({...input,pastryMix}).ok);
  input.products.cookie.batchExtra = -1;
  assert.ok(!S.validateMargins(input).ok);
  input.products.cookie.batchExtra = 0;
  input.products.cookie.estimate.ht = 8;
  assert.ok(!S.validateMargins(input).ok);
});

test("Le point mort reste suspendu quand une provision est à confirmer", () => {
  const {margins} = S.validateMargins({vat:10,fixedProvisional:true,fixedMonthly:1500});
  assert.equal(margins.fixedPartial,true);
  assert.equal(margins.fixedProvisional,true);
});

test("Seuils de CA HT avec capital sur 60 mois et salaire chargé", () => {
  const input = { vat:10, fixedMonthly:"3000", capital:"60000", managerMonthly:"2000,50" };
  const {ok, margins} = S.validateMargins(input);
  assert.ok(ok);
  assert.deepEqual(S.validateMargins(margins).margins, margins);
  const totals = { rate:0.8, coverage:0.6 };
  const targets = m => S.breakEvenTargets(m, totals);
  assert.deepEqual(targets(margins), [375000, 500000, 750063]);
  assert.deepEqual(targets({fixedMonthly:3000}), [375000, null, null]);
  assert.deepEqual(targets({...margins, managerMonthly:null}), [375000, 500000, null]);
  assert.equal(targets({...margins, fixedPartial:true}), null);
  assert.equal(targets({...margins, fixedProvisional:true}), null);
  assert.equal(targets({...margins, fixedMonthly:null}), null);
  for (const change of [{rate:0}, {rate:-0.1}, {coverage:0.599}]) {
    assert.deepEqual(S.breakEvenTargets(margins, {...totals, ...change}), [null,null,null]);
  }
  for (const key of ["capital","managerMonthly"]) {
    for (const invalid of [-1, "abc", 1e7, Infinity]) assert.equal(S.validateMargins({...input,[key]:invalid}).ok, false);
  }
});

function daysOfSales(from, to) {
  const days = {};
  for (let d=from; d<=to; d=S.addDays(d,1)) {
    days[d] = {...S.emptyDay(), ca:11000, tickets:1, products:{cafe:{name:"Café", qty:25, ttc:11000, ht:10000}}};
  }
  return days;
}

test("Cumul mensuel net et projection sur sept jours complets à cheval sur deux années", () => {
  const days = daysOfSales("2026-12-25", "2027-01-02");
  days["2026-12-25"].ca = 99000; // huit jours avant, hors moyenne
  days["2026-12-27"] = S.emptyDay();
  days["2027-01-02"].ca = 5500; // journée en cours, hors moyenne
  days["2027-01-02"].refunds = 5500;
  const open = day => day !== "2026-12-27" && day !== "2027-01-03";
  const result = S.monthlyProgress(days, "2027-01", "2027-01-02", [15000,25000,999999], open);
  assert.equal(result.average, 10000);
  assert.equal(result.actual, 15000);
  assert.equal(result.points.length, 31);
  assert.equal(result.points[2].value, result.actual);
  assert.deepEqual(result.crossings, [
    {day:"2027-01-02",value:15000,projected:false},
    {day:"2027-01-04",value:25000,projected:true},
    null
  ]);
});

test("Mois clos, année bissextile et jours manquants", () => {
  const days = daysOfSales("2024-02-01","2024-02-29");
  const calculate = today => S.monthlyProgress(days, "2024-02", today, [10000,290000,300000], () => true);
  const closed = calculate("2024-03-05");
  assert.equal(closed.average, null);
  assert.equal(closed.points.length, 29);
  assert.deepEqual(closed.crossings.map(p => p?.day ?? null), ["2024-02-01","2024-02-29",null]);
  assert.deepEqual(calculate("2024-02-29"), closed);
  const early = calculate("2024-02-02");
  assert.equal(early.average, null);
  assert.equal(early.points.length, 2);
  delete days["2024-02-03"];
  assert.equal(calculate("2024-03-05"), null);
  delete days["2024-02-01"].products;
  assert.equal(calculate("2024-02-01"), null);
});

test("Une semaine sans vente ne crée aucune date fictive de rentabilité", () => {
  const days = daysOfSales("2026-12-01", "2026-12-08");
  for (const day in days) days[day] = S.emptyDay();
  const result = S.monthlyProgress(days, "2026-12", "2026-12-08", [1,null,null], () => true);
  assert.equal(result.average,0);
  assert.equal(result.points.at(-1).value,0);
  assert.deepEqual(result.crossings,[null,null,null]);
});
