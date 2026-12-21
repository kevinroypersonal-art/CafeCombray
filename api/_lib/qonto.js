"use strict";
// Lecture seule. Ne jamais journaliser de réponse brute, même en cas d'erreur.
const S = require("../../sales-model");
const configured = () => !!(process.env.QONTO_LOGIN && process.env.QONTO_SECRET_KEY);
const pid = text => /\bPID[ -]?(\d+)\b/i.exec(text)?.[1] || null;

async function get(path, params) {
  const url = new URL("https://thirdparty.qonto.com/v2/" + path);
  if (params) url.search = params.toString();
  const response = await fetch(url, {
    redirect: "error", signal: AbortSignal.timeout(10000),
    headers: { Authorization: process.env.QONTO_LOGIN + ":" + process.env.QONTO_SECRET_KEY, Accept: "application/json" }
  });
  if (!response.ok) throw Object.assign(new Error("Qonto indisponible"), { code: response.status });
  return response.json();
}

function movement(t, account) {
  if (!t.id || t.currency !== "EUR" || !Number.isSafeInteger(t.amount_cents) ||
      !["credit", "debit"].includes(t.side) || t.bank_account_id !== account) throw new Error("Mouvement invalide");
  const settled = t.status === "completed";
  const date = Date.parse(settled ? t.settled_at : t.emitted_at || t.created_at);
  if (!Number.isFinite(date)) throw new Error("Date absente");
  const label = String(t.clean_counterparty_name || t.label || "Sans libellé").slice(0, 100);
  const text = [t.label, t.reference, label].join(" ");
  const sumup = t.side === "credit" && /sum[ -]?up/i.test(text);
  return {
    id: t.id, account, day: S.parisSlot(date).day, label,
    amount: Math.abs(t.amount_cents) * (t.side === "credit" ? 1 : -1),
    pending: !settled, sumup, pid: sumup ? pid(text) : null,
    missing: !!t.attachment_required && !t.attachment_ids?.length,
    hint: String(t.cashflow_subcategory?.name || t.cashflow_category?.name || "").slice(0, 60)
  };
}

async function read(previous, from, until) {
  const { organization } = await get("organization");
  const selected = (process.env.QONTO_ACCOUNT_IDS || "").split(",").map(x => x.trim()).filter(Boolean);
  const active = organization.bank_accounts.filter(a => a.status === "active" && !a.is_external_account && a.currency === "EUR");
  const accounts = active.filter(a => selected.length ? selected.includes(a.id) : a.main);
  if (!accounts.length || (selected.length && accounts.length !== selected.length)) throw new Error("Compte indisponible");
  const rows = new Map();
  for (const account of accounts) {
    if (!Number.isSafeInteger(account.balance_cents)) throw new Error("Solde absent");
    const resume = previous?.accounts.some(a => a.id === account.id) && previous.at;
    if (resume) for (const r of previous.rows) if (r.account === account.id && r.day >= from) rows.set(r.id, r);
    const query = new URLSearchParams({
      bank_account_id: account.id, per_page: "100",
      updated_at_from: resume ? new Date(Date.parse(resume) - 300000).toISOString() : S.addDays(from, -1) + "T00:00:00Z",
      updated_at_to: until
    });
    for (const status of ["completed", "pending", "declined", "reversed"]) query.append("status[]", status);
    let page = 1;
    while (page) {
      query.set("page", page);
      const { transactions, meta } = await get("transactions", query);
      for (const t of transactions) {
        rows.delete(t.id);
        if (t.status === "declined" || t.status === "reversed") continue;
        if (!["completed", "pending"].includes(t.status)) throw new Error("Statut inconnu");
        const row = movement(t, account.id);
        if (row.day >= from) rows.set(row.id, row);
      }
      if (meta.next_page != null && !(Number(meta.next_page) > page)) throw new Error("Pagination invalide");
      page = Number(meta.next_page);
    }
  }
  return { at: until, from, accounts: accounts.map(a => ({ id: a.id, name: a.name, balance: a.balance_cents })),
    rows: [...rows.values()].sort((a,b) => b.day.localeCompare(a.day)) };
}

module.exports = { configured, read, pid };
