"use strict";
const S = require("../../sales-model");
const ds = require("./datastore");
const qonto = require("./qonto");
const sumup = require("./sumup");
const { httpError } = require("./http");

const common = ["À classer", "Virement interne"];
const credit = [...common, "Versement SumUp", "Recette hors caisse", "Déjà en caisse", "Dépôt espèces", "Remboursement fournisseur", "Apport / emprunt", "Autre entrée"];
const debit = [...common, "Café et boissons", "Cuisine et pâtisserie", "Livres", "Personnel et cotisations", "Loyer", "Énergie et eau", "Assurances", "Logiciels et services", "Entretien", "Frais bancaires", "Impôts et taxes", "Investissements", "Financement", "Autre sortie"];
const sumCategory = credit[2];
debit.push("Courses et consommables", "Emballages", "Télécoms", "Travaux et équipement", "Dépense ponctuelle");
const costKinds = ["Fixe", "Variable", "Hors budget courant", "À vérifier"];
const defaults = new Map([
  ...["Loyer","Énergie et eau","Télécoms","Assurances","Personnel et cotisations","Logiciels et services"].map(c=>[c,"Fixe"]),
  ...["Café et boissons","Cuisine et pâtisserie","Livres","Emballages","Courses et consommables"].map(c=>[c,"Variable"]),
  ...["Virement interne","Investissements","Financement","Travaux et équipement","Dépense ponctuelle"].map(c=>[c,"Hors budget courant"])
]);

// Les flux sont signés en centimes. Un remboursement diminue le coût du mois
// de son crédit. Les autres entrées ne constituent jamais une charge négative.
function costKind(row, override) {
  if (row.pending || !row.amount || (row.amount>0 && row.category!=="Remboursement fournisseur")) return null;
  if (row.category==="Virement interne") return "Hors budget courant";
  return costKinds.includes(override) ? override : defaults.get(row.category) || "À vérifier";
}

function costMonths(rows) {
  const months = {};
  for (const r of rows) {
    if (!r.costKind) continue;
    const month = r.day.slice(0,7);
    const totals = months[month] ||= Object.fromEntries(costKinds.map(k=>[k,0]));
    totals[r.costKind] -= r.amount;
  }
  return months;
}

// Échéances budgétées, indépendantes des débits effectivement réglés.
function monthlyBudget(lines) {
  const budget = { net:0, pending:0, gross:0 };
  for (const line of lines) {
    const bucket = line.basis === "TTC" ? "gross" : ["À confirmer","TTC provisionné"].includes(line.basis) ? "pending" : "net";
    budget[bucket] += Math.round(line.amount / (line.months || 1));
  }
  return budget;
}
const historyDays = 120;

function cents(n) {
  if (n == null || n === "" || !Number.isFinite(Number(n))) throw new Error("Montant manquant");
  return Math.round(Number(n)*100);
}

// Les API SumUp fournissent une ligne par paiement ou déduction. Rapprocher le lot, jamais les tickets.
function batches(lines) {
  const groups = new Map(), seen = new Set();
  for (const p of lines) {
    if (p.id == null || p.currency !== "EUR" || !/^\d{4}-\d\d-\d\d$/.test(p.date) ||
        !["SUCCESSFUL","FAILED"].includes(p.status)) throw new Error("Versement invalide");
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    const ref = String(p.reference || "").trim().slice(0,100);
    const pid = qonto.pid(ref) || (/^\d+$/.test(ref) ? ref : null);
    const failed = p.status === "FAILED";
    const id = [p.date,failed ? "failed" : "ok",pid || ref || p.id].join("/");
    const lot = groups.get(id) || { id, day:p.date, failed, pid, ref, amount:0, fee:0, deductions:0, count:0 };
    if (p.type === "PAYOUT") lot.amount += cents(p.amount);
    else if (/_DEDUCTION$/.test(p.type)) lot.deductions += Math.abs(cents(p.amount));
    else throw new Error("Type inconnu");
    lot.fee += cents(p.fee);
    lot.count++;
    groups.set(id,lot);
  }
  return [...groups.values()].sort((a,b) => b.day.localeCompare(a.day));
}

async function readPayouts(from, until) {
  const merchant = await sumup.merchantCode();
  const lines = [];
  async function window(start,end) {
    const data = await sumup.payouts(merchant,start,end);
    const items = Array.isArray(data) ? data : data?.payouts;
    if (!Array.isArray(items)) throw new Error("Réponse incomplète");
    if (items.length < 9999) { lines.push(...items); return; }
    if (start === end) throw new Error("Limite de lecture");
    const middle = S.addDays(start,Math.floor(S.daysBetween(start,end)/2));
    await window(start,middle);
    await window(S.addDays(middle,1),end);
  }
  const end = S.parisSlot(Date.parse(until)).day;
  for (let d=from; d<=end; d=S.addDays(d,31)) {
    await window(d, S.addDays(d,30) < end ? S.addDays(d,30) : end);
  }
  return { from, at:until, lots:batches(lines) };
}

const ready = () => ({ bank:qonto.configured(), payouts:!!process.env.SUMUP_API_KEY });

async function refresh(source) {
  if (!ready()[source]) return "absent";
  const name = "finance-"+source, old = await ds.getDoc(name);
  const now = new Date(), from = S.addDays(S.parisSlot(now).day,1-historyDays);
  let data;
  try {
    data = source === "bank" ? await qonto.read(old.data?.at ? old.data : null,from,now.toISOString())
      : await readPayouts(from,now.toISOString());
  } catch (e) {
    // Une erreur externe peut contenir des données bancaires. Ne persister que le motif générique.
    const denied = [401,403].includes(e.code || e.status);
    data = { ...old.data, error:denied ? "Accès refusé" : "Import interrompu", attempted:now.toISOString() };
  }
  await ds.putDoc(name,data,old.version,"synchronisation");
  return data.error || "ok";
}

async function sync() {
  const [bank,payouts] = await Promise.all([refresh("bank"),refresh("payouts")]);
  return { bank,payouts };
}

const ruleKey = r => (r.amount > 0 ? "+" : "-") + r.label.toLowerCase().trim();
const same = (l,r) => r.pid && l.pid === r.pid;
function fits(l,r) {
  if (l.failed || r.category !== sumCategory || r.pending || r.amount <= 0) return false;
  const net = l.amount - l.deductions;
  // Certaines références indiquent déjà le net. Ne jamais soustraire la commission deux fois.
  return (r.amount === net || r.amount === net-l.fee) && Math.abs(S.daysBetween(l.day,r.day)) <= 10;
}

function reconcile(bank,payouts,notes) {
  const rows = (bank?.rows || []).map(r => {
    const manual = notes.categories?.[r.id], rule = notes.rules?.[ruleKey(r)];
    const row = { ...r, category:manual || rule || (r.pid ? sumCategory : common[0]), rule, manual };
    row.costOverride = notes.costs?.[r.id];
    row.costKind = costKind(row,row.costOverride);
    return row;
  });
  const lots = (payouts?.lots || []).map(l => ({ ...l }));
  const transfers = rows.filter(r => !r.pending && r.category === sumCategory);
  function link(l,r,manual) {
    r.lot = l.id;
    l.bank = r.id;
    l.manual = manual;
    l.received = r.amount;
  }
  for (const l of lots) {
    const saved = notes.links?.[l.id];
    if (!saved) continue;
    const r = transfers.find(t => t.id === saved.row);
    if (r && !r.lot && fits(l,r) && saved.fingerprint === fingerprint(l,r)) link(l,r,true);
    else l.review = true;
  }
  for (const l of lots) {
    if (l.bank || l.failed || l.review || notes.blocked?.[l.id] || !l.pid || l.deductions) continue;
    const candidates = transfers.filter(r => same(l,r));
    if (candidates.length === 1 && lots.filter(x => !x.failed && x.pid === l.pid).length === 1 &&
        !candidates[0].lot && fits(l,candidates[0])) link(l,candidates[0],false);
  }
  for (const l of lots) if (!l.bank && !l.failed) {
    l.choices = transfers.filter(r => !r.lot && fits(l,r)).map(r => r.id);
    const suspect = transfers.find(r => same(l,r));
    if (suspect) { l.review = true; l.observed = suspect.amount; }
  }
  return { rows,lots };
}

function fingerprint(l,r) {
  return JSON.stringify([l.amount,l.fee,l.deductions,l.count,r.amount,r.day,r.pid]);
}

function edit(view,notes,body) {
  const invalid = () => { throw httpError(422,"Opération non disponible. Actualisez les données."); };
  const r = view.rows.find(x => x.id === body.row);
  if (body.action === "cost") {
    if (!r?.costKind || r.category==="Virement interne" ||
        !(body.kind==="" || costKinds.includes(body.kind))) invalid();
    notes.costs ||= {};
    if (body.kind) notes.costs[r.id]=body.kind;
    else delete notes.costs[r.id];
    return;
  }
  if (body.action === "monthly") {
    if (!Array.isArray(body.lines) || body.lines.length>80) invalid();
    notes.monthly = body.lines.map(line=>{
      if (!line || typeof line.label!=="string" || !line.label.trim() || line.label.length>70 ||
          !Number.isSafeInteger(line.amount) || line.amount<0 || line.amount>1e9 ||
          (line.months !== undefined && ![1,3,6,12].includes(line.months)) ||
          !["HT","TTC","TTC provisionné","Sans TVA","À confirmer"].includes(line.basis) || typeof line.detail!=="string" || line.detail.length>180) invalid();
      return {label:line.label.trim(),amount:line.amount,basis:line.basis,detail:line.detail.trim(),
        ...(line.months > 1 ? {months:line.months} : {})};
    });
    return;
  }
  if (body.action === "category") {
    if (!r || r.pending || r.lot || !(r.amount > 0 ? credit : debit).includes(body.category)) invalid();
    notes.categories ||= {};
    notes.rules ||= {};
    if (body.rule) {
      if (r.label === "Sans libellé" || r.sumup || body.category === sumCategory) invalid();
      if (body.category === common[0]) delete notes.rules[ruleKey(r)];
      else notes.rules[ruleKey(r)] = body.category;
      delete notes.categories[r.id];
    } else notes.categories[r.id] = body.category;
    if (body.category!==r.category && notes.costs) delete notes.costs[r.id];
    return;
  }
  const l = view.lots.find(x => x.id === body.lot);
  if (!l) invalid();
  notes.links ||= {};
  notes.blocked ||= {};
  if (body.action === "unlink" && (l.bank || l.review)) {
    delete notes.links[l.id];
    notes.blocked[l.id] = true;
  } else if (body.action === "link" && r && l.choices?.includes(r.id)) {
    notes.links[l.id] = { row:r.id, fingerprint:fingerprint(l,r) };
    delete notes.blocked[l.id];
  } else invalid();
}

async function dashboard(change,author) {
  const [b,p,n] = await Promise.all(["bank","payouts","notes"].map(x=>ds.getDoc("finance-"+x)));
  const bank = b.data, payouts = p.data, notes = n.data || {};
  let version = n.version;
  let view = reconcile(bank,payouts,notes);
  if (change) {
    if (change.version !== version || change.bankAt !== bank?.at || change.payoutAt !== payouts?.at)
      throw httpError(409,"Les données ont changé. Rechargez avant de corriger.");
    edit(view,notes,change);
    version = await ds.putDoc("finance-notes",notes,version,author);
    view = reconcile(bank,payouts,notes);
  }
  const { rows, ...status } = bank || {};
  const { lots, ...payoutStatus } = payouts || {};
  // Les ventes restent à leur date de caisse. Ne jamais les ajouter aux crédits Qonto.
  const sales = {};
  if (bank?.at && process.env.SUMUP_API_KEY) {
    const days = await ds.getDays(bank.from,S.parisSlot(Date.parse(bank.at)).day);
    for (const [day,value] of Object.entries(days)) {
      sales[day] = { ca:value.ca, cash:value.types?.CASH || 0 };
    }
  }
  return { ...view, sales, bank:status, payouts:payoutStatus, ready:ready(), version, credit, debit,
    costKinds, costMonths:costMonths(view.rows), monthly:notes.monthly||[], budget:monthlyBudget(notes.monthly||[]) };
}

module.exports = { dashboard, sync, reconcile, edit, batches, readPayouts, costMonths, monthlyBudget };
