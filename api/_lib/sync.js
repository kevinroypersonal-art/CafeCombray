"use strict";
// Synchronisation SumUp → dépôt de données, par morceaux reprenables (chaque appel s'arrête avant `budgetMs`).
//  1. Encaissements (CA, tickets, heures, moyens de paiement) : par fenêtres de 31 jours, en relisant les 14 derniers
//     jours à chaque passage (un remboursement est déduit du jour de la vente, il peut arriver plusieurs jours après).
//  2. Produits vendus : l'API « sales » se lit de la plus récente à la plus ancienne ; un jour n'est écrit qu'une fois
//     entièrement parcouru, le jour en cours de lecture reste dans l'état entre deux appels. Par jour : produits
//     (colonne products) et chiffres par vente (colonne detail : ventes, articles, catégories, combinaisons de catégories, TVA).
//     SALES_SCHEMA change quand on stocke plus de choses : l'historique des produits est alors relu en entier.
// Stockage : table sales_days (un jour par ligne) et document « sumup-etat » (datastore.js).
const ds = require("./datastore");
const sumup = require("./sumup");
const S = require("../../sales-model.js");

const STATE = "sumup-etat";
const HISTORY_DAYS = Math.max(7, Math.min(800, Number(process.env.SUMUP_HISTORY_DAYS) || 120));
const REREAD_DAYS = 14;
const SALES_SCHEMA = 2;

async function runSync({ budgetMs = 40000, now = Date.now() } = {}) {
  const deadline = Date.now() + budgetMs;
  const st = await ds.getDoc(STATE);
  const state = st.data || {};
  const today = S.parisSlot(now).day;
  const start = S.addDays(today, -(HISTORY_DAYS - 1));
  const vat = ((await ds.getDoc("marges")).data?.vat ?? 10) / 100;
  // Écritures en attente : encaissements et produits, par jour (colonnes distinctes, écrites séparément).
  const payRows = new Map(), productRows = new Map(); // productRows : jour → { products, detail }

  async function save(extra) {
    await ds.saveDays([...payRows.values()]);
    await ds.saveDays([...productRows].map(([day, x]) => ({ day, products: x.products, detail: x.detail })));
    Object.assign(state, extra, { lastRunAt: new Date(now).toISOString() });
    await ds.putDoc(STATE, state, st.version, "synchronisation");
  }

  try {
    state.merchant = state.merchant || await sumup.merchantCode();

    // 1. Encaissements
    let from = state.paymentsDay ? S.addDays(state.paymentsDay, -(REREAD_DAYS - 1)) : start;
    if (from < start) from = start;
    let progressed = false; // au moins une fenêtre par appel, même avec un budget minuscule
    while (from <= today && (!progressed || Date.now() < deadline)) {
      progressed = true;
      const to = S.addDays(from, 30) < today ? S.addDays(from, 30) : today;
      // Fenêtre élargie d'un jour de chaque côté : on ne garde que les jours de Paris demandés.
      const list = await sumup.payments(state.merchant, S.addDays(from, -1) + "T00:00:00Z", S.addDays(to, 1) + "T23:59:59Z");
      const agg = S.paymentDays(list);
      for (let d = from; d <= to; d = S.addDays(d, 1)) {
        const src = agg[d] || S.emptyDay();
        payRows.set(d, { day: d, ca: src.ca, refunds: src.refunds, tickets: src.tickets, hours: src.hours, types: src.types });
      }
      state.paymentsDay = to;
      from = S.addDays(to, 1);
    }
    if (from <= today) { await save({ phase: "encaissements", lastError: null }); return { done: false, phase: "encaissements", reached: state.paymentsDay }; }

    // 2. Produits vendus
    let b = state.salesWalk;
    if (b && b.schema !== SALES_SCHEMA) b = state.salesWalk = null;
    if (!b && state.salesSchema !== SALES_SCHEMA) state.salesDay = null; // nouvelles colonnes : tout relire
    if (!b) {
      const stopBefore = state.salesDay && S.addDays(state.salesDay, -1) > start ? S.addDays(state.salesDay, -1) : start;
      b = state.salesWalk = { schema: SALES_SCHEMA, cursor: null, stopBefore, startedDay: today, upper: S.addDays(today, 1), pendingDay: null, pending: {}, pendingDetail: S.emptyDetail() };
    }
    const none = () => ({ products: {}, detail: S.emptyDetail() });
    function finalize(d, products, detail) {
      productRows.set(d, { products, detail });
      // Jours sans aucune vente entre ce jour et le précédent écrit : produits connus, et vides.
      for (let x = S.addDays(d, 1); x < b.upper; x = S.addDays(x, 1)) productRows.set(x, none());
      b.upper = d;
    }
    let done = false;
    let read = false;
    while (!done && (!read || Date.now() < deadline)) {
      read = true;
      const page = await sumup.salesPage(state.merchant, b.cursor);
      for (const sale of page.sales) {
        const d = S.parisSlot(sale.ts).day;
        if (d > b.startedDay) continue; // vendu après minuit pendant la lecture : au prochain passage
        if (d < b.stopBefore) { done = true; break; }
        if (d !== b.pendingDay) {
          if (b.pendingDay) finalize(b.pendingDay, b.pending, b.pendingDetail);
          b.pendingDay = d; b.pending = {}; b.pendingDetail = S.emptyDetail();
        }
        S.addItems(b.pending, sale.items, vat);
        S.addSale(b.pendingDetail, sale.items, vat);
      }
      if (!done && !page.next) done = true;
      else if (!done) b.cursor = page.next;
    }
    if (!done) { await save({ phase: "produits", lastError: null }); return { done: false, phase: "produits", reached: b.pendingDay }; }

    if (b.pendingDay) finalize(b.pendingDay, b.pending, b.pendingDetail);
    for (let x = b.stopBefore; x < b.upper; x = S.addDays(x, 1)) productRows.set(x, none());
    const salesDay = b.startedDay;
    state.salesWalk = null;
    await save({ salesDay, salesSchema: SALES_SCHEMA, phase: "ok", lastError: null, lastDoneAt: new Date(now).toISOString() });
    return { done: true, phase: "ok" };
  } catch (e) {
    // L'erreur est gardée pour l'administration ; un conflit (deux synchronisations à la fois) n'en est pas une.
    if (e.status !== 409) {
      try { const fresh = await ds.getDoc(STATE); await ds.putDoc(STATE, { ...(fresh.data || {}), lastError: e.message, lastErrorAt: new Date(now).toISOString() }, fresh.version, "synchronisation"); } catch { /* tant pis */ }
    }
    throw e;
  }
}

/** Jours de `from` à `to`. */
function readDays(from, to) { return ds.getDays(from, to); }

async function status() {
  const { data } = await ds.getDoc(STATE);
  const s = data || {};
  return { configured: sumup.configured(), historyDays: HISTORY_DAYS, lastRunAt: s.lastRunAt || null, lastDoneAt: s.lastDoneAt || null, paymentsDay: s.paymentsDay || null, salesDay: s.salesDay || null, phase: s.phase || null, lastError: s.lastError || null, lastErrorAt: s.lastErrorAt || null };
}

module.exports = { runSync, readDays, status, HISTORY_DAYS };
