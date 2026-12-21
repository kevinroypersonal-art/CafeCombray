"use strict";
const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const dir = fs.mkdtempSync(require("node:path").join(require("node:os").tmpdir(),"combray-"));
after(()=>fs.rmSync(dir,{recursive:true,force:true}));
delete process.env.SUPABASE_URL;
delete process.env.VERCEL;
delete process.env.QONTO_ACCOUNT_IDS;
Object.assign(process.env,{
  COMBRAY_DATA_DIR:dir, ADMIN_PASSWORD:"mot-de-passe-equipe", CRON_SECRET:"secret-cron-de-test",
  QONTO_LOGIN:"test", QONTO_SECRET_KEY:"secret-test",
  SUMUP_API_KEY:"fake", SUMUP_MERCHANT_CODE:"TEST"
});
const auth = require("../api/_lib/auth");
const finance = require("../api/_lib/finance");
const qonto = require("../api/_lib/qonto");
const api = require("../api/admin/finance");
const cron = require("../api/cron/finance");
const S = require("../sales-model");
const at = new Date().toISOString();
const day = S.parisSlot(Date.now()).day;
const account = {id:"compte",status:"active",currency:"EUR",main:true,balance_cents:5000,iban:"NE-PAS-STOCKER"};
const item = {id:"a",bank_account_id:account.id,status:"completed",currency:"EUR",amount_cents:9900,side:"credit",
  label:"SumUp",reference:"PID123-SUMUP",settled_at:at,emitted_at:at,note:"NE-PAS-STOCKER"};
const p = {id:1,currency:"EUR",date:day,amount:50,fee:0.5,status:"SUCCESSFUL",type:"PAYOUT",reference:"PID123"};
const line = {id:"a",label:"SumUp",pid:"123",day,amount:9900};
const supplier = {id:"b",label:"Le Torréfacteur",day,amount:-10000};
const batch = finance.batches([p,{...p,id:2},p]);
const ok = obj => new Response(JSON.stringify(obj));
function mockBank(t, pages) {
  t.mock.method(global,"fetch",async (url,opts)=>{
    assert.equal(url.origin,"https://thirdparty.qonto.com");
    assert.equal(opts.headers.Authorization,"test:secret-test");
    assert.equal(opts.redirect,"error");
    if (url.pathname==="/v2/organization") return ok({organization:{bank_accounts:[account]}});
    assert.equal(url.pathname,"/v2/transactions");
    assert.deepEqual(url.searchParams.getAll("status[]"),["completed","pending","declined","reversed"]);
    return pages(url.searchParams);
  });
}

test("Qonto paginé, changement de statut, date Paris, données minimales",async t=>{
  let next = false;
  mockBank(t,q=>{
    if (next) {
      assert.equal(Date.parse(q.get("updated_at_from")),Date.parse(at)-300000);
      return ok({transactions:[{...item,status:"reversed"},{...item,id:"b",side:"debit",settled_at:"2026-03-31T23:10:00Z"}],meta:{next_page:null}});
    }
    return q.get("page")==="1" ? ok({transactions:[item],meta:{next_page:2}}) :
      ok({transactions:[item,{...item,id:"b",status:"pending"},{...item,id:"c",status:"declined"}],meta:{next_page:null}});
  });
  const a = await qonto.read(null,"2026-01-01","2026-12-31T00:00:00Z");
  assert.equal(a.rows.length,2);
  assert.equal(a.rows.find(r=>r.id==="a").pid,"123");
  assert.equal(a.rows.find(r=>r.id==="b").pending,true);
  assert.ok(!JSON.stringify(a).includes("NE-PAS-STOCKER"));
  next=true;
  const b = await qonto.read({...a,at},"2026-01-01",at);
  assert.equal(b.rows.length,1);
  assert.equal(b.rows[0].day,"2026-04-01");
  assert.equal(b.rows[0].amount,-9900);
  assert.equal(b.rows[0].pending,false);
});

test("Lot groupé, crédits ambigus, frais, déductions, échecs et rapprochement intermois",()=>{
  assert.equal(batch.length,1);
  assert.equal(batch[0].fee,100);
  assert.equal(batch[0].amount,10000);
  const check=(rs,ls=batch)=>finance.reconcile({rows:rs},{lots:ls},{}).lots[0].bank;
  assert.equal(check([line]),"a");
  assert.equal(check([{...line,amount:9901}]),undefined);
  assert.equal(check([{...line,pending:true}]),undefined);
  assert.equal(check([line,{...line,id:"b"}]),undefined);
  assert.equal(check([line],[{...batch[0],failed:true}]),undefined);
  assert.equal(check([{...line,day:"2026-12-01"}],[{...batch[0],day:"2026-11-29"}]),"a");
  assert.equal(check([line],[{...batch[0],deductions:100}]),undefined);
  assert.equal(finance.batches([{...p,type:"REFUND_DEDUCTION",amount:-12.25}])[0].deductions,1225);
});

test("Règles par fournisseur, correction prioritaire, lien réversible et sans double emploi",()=>{
  const notes={}, view=()=>finance.reconcile({rows:[line,supplier,{...supplier,id:"c"}]},{lots:batch},notes);
  finance.edit(view(),notes,{action:"category",row:"b",category:"Livres",rule:true});
  assert.equal(view().rows[2].category,"Livres");
  finance.edit(view(),notes,{action:"category",row:"c",category:"Loyer"});
  assert.equal(view().rows[2].category,"Loyer");
  assert.throws(()=>finance.edit(view(),notes,{action:"category",row:"b",category:"Recette hors caisse"}));
  const link={action:"link",row:"a",lot:batch[0].id};
  finance.edit(view(),notes,{...link,action:"unlink"});
  assert.equal(view().lots[0].bank,undefined);
  finance.edit(view(),notes,link);
  assert.equal(view().lots[0].manual,true);
  assert.throws(()=>finance.edit(view(),notes,link));
  assert.equal(finance.reconcile({rows:[{...line,amount:1}]},{lots:batch},notes).lots[0].review,true);
});

test("Un import échoué ne remplace ni les données ni le curseur, et ne divulgue pas la réponse",async t=>{
  let fail=false;
  mockBank(t,()=>fail ? new Response("NE-PAS-STOCKER",{status:403}) : ok({transactions:[item],meta:{next_page:null}}));
  global.__sumupFetch=async url=>{
    assert.match(url,/\/merchants\/TEST\/payouts\?/);
    return ok([p,{...p,id:2}]);
  };
  t.after(()=>delete global.__sumupFetch);
  await finance.sync();
  const r = await finance.dashboard();
  assert.equal(r.lots[0].bank,"a");
  fail=true;
  await finance.sync();
  const reread=await finance.dashboard();
  assert.equal(reread.bank.at,r.bank.at);
  assert.equal(reread.rows.length,1);
  assert.equal(reread.bank.error,"Accès refusé");
  assert.ok(!JSON.stringify(reread).includes("NE-PAS-STOCKER"));
  assert.equal(fs.statSync(dir+"/doc-finance-bank.json").mode & 0o777,0o600);
});

test("La session admin suffit pour consulter, synchroniser et corriger les finances",async t=>{
  mockBank(t,()=>ok({transactions:[item],meta:{next_page:null}}));
  global.__sumupFetch=async ()=>ok([p]);
  t.after(()=>delete global.__sumupFetch);
  const cookie=auth.sessionCookie({headers:{host:"localhost"}},"Marie").split(";")[0];
  async function run(method="GET",body={},extra={},handler=api) {
    const headers={host:"localhost","content-type":"application/json",cookie,...extra};
    const res={setHeader(k,v){this[k]=v;},end(v){this.json=JSON.parse(v);}};
    await handler({headers,method,body},res);
    return res;
  }
  for (const method of ["GET","POST","PUT"]) {
    assert.equal((await run(method,{action:"sync"},{cookie:""})).statusCode,401);
  }
  for (const method of ["POST","PUT"]) {
    assert.equal((await run(method,{action:"sync"},{origin:"https://example.org"})).statusCode,403);
  }
  const view=await run();
  assert.equal(view.statusCode,200);
  assert.ok(Array.isArray(view.json.rows));
  assert.equal(view["Set-Cookie"],undefined);
  assert.equal(view["Cache-Control"],"no-store");
  const synced=await run("POST",{action:"sync"});
  assert.equal(synced.statusCode,200);
  const {bank,payouts,version,rows}=synced.json;
  assert.equal(rows[0].id,"a");
  assert.ok(bank.at && payouts.at);
  const lines=[{label:"Assurance",basis:"Sans TVA",amount:1234,detail:"Prime"}];
  const saved=await run("PUT",{action:"monthly",lines,version,bankAt:bank.at,payoutAt:payouts.at});
  assert.equal(saved.statusCode,200);
  assert.deepEqual((await run()).json.monthly,lines);
  assert.equal(JSON.parse(fs.readFileSync(dir+"/doc-finance-notes.json")).updated_by,"Marie");

  assert.equal((await run("GET",{},{},cron)).statusCode,401);
  const nightly=await run("GET",{},{cookie:"",authorization:"Bearer "+process.env.CRON_SECRET},cron);
  assert.deepEqual(nightly.json,{bank:"ok",payouts:"ok"});
});

test("Coûts Qonto : charges nettes par mois, hors caisse, transferts et règlements en attente",()=>{
  const row=(id,amount,extra={})=>({...supplier,day:"2026-11-05",id,amount,...extra});
  const rows=[row("a",-1000),row("b",-2000),row("c",-3000),row("d",-4000),
    row("e",200),row("f",5600),row("g",-1500,{pending:true}),row("h",-600,{day:"2026-12-01"})];
  const notes={rules:{"-le torréfacteur":"Café et boissons"},categories:{
    b:"Loyer",c:"Virement interne",d:"À classer",e:"Remboursement fournisseur",f:"Versement SumUp"},
    costs:{e:"Variable",c:"Fixe"}};
  const view=()=>finance.reconcile({rows},null,notes);
  const totals=()=>finance.costMonths(view().rows);
  assert.deepEqual(totals()["2026-11"],{Fixe:2000,Variable:800,"Hors budget courant":3000,"À vérifier":4000});
  assert.equal(totals()["2026-12"].Variable,600);
  finance.edit(view(),notes,{action:"cost",row:"a",kind:"Fixe"});
  assert.equal(totals()["2026-11"].Fixe,3000);
  finance.edit(view(),notes,{action:"cost",row:"a",kind:""});
  assert.equal(totals()["2026-11"].Fixe,2000);
  for(const id of ["c","f","g"]) assert.throws(()=>finance.edit(view(),notes,{action:"cost",row:id,kind:"Variable"}));
  assert.throws(()=>finance.edit(view(),notes,{action:"cost",row:"a",kind:"Autre"}));
  const monthly={label:"Assurance",basis:"Sans TVA",amount:1234,detail:"Prime"};
  finance.edit(view(),notes,{action:"monthly",lines:[monthly]});
  assert.deepEqual(notes.monthly,[monthly]);
  assert.equal(totals()["2026-11"].Fixe,2000);
  for(const amount of [-1,1.1,null])assert.throws(()=>finance.edit(view(),notes,{action:"monthly",lines:[{...monthly,amount}]}));
});

test("Échéances trimestrielles : mensualiser les provisions hors des flux réels", () => {
  const notes={}, view=finance.reconcile({rows:[]},null,notes);
  const rent={label:"Loyer",amount:300000,months:3,basis:"À confirmer",detail:"Début du trimestre"};
  const lines=[rent,{...rent,months:1,amount:2000,basis:"Sans TVA"},{...rent,months:12,amount:12000,basis:"HT"},
    {...rent,months:6,amount:10000,basis:"TTC"}];
  finance.edit(view,notes,{action:"monthly",lines});
  assert.equal(notes.monthly[0].months,3);
  assert.deepEqual(finance.monthlyBudget(notes.monthly),{net:3000,pending:100000,gross:1667});
  finance.edit(view,notes,{action:"monthly",lines:[{...rent,basis:"TTC provisionné",amount:339000},...lines.slice(1)]});
  assert.equal(notes.monthly[0].basis,"TTC provisionné");
  assert.deepEqual(finance.monthlyBudget(notes.monthly),{net:3000,pending:113000,gross:1667});
  assert.deepEqual(finance.costMonths(view.rows),{});
  notes.monthly[0].basis="HT";
  assert.deepEqual(finance.monthlyBudget(notes.monthly),{net:116000,pending:0,gross:1667});
  for(const months of [0,null,1.1,13,"3"])assert.throws(()=>finance.edit(view,notes,{action:"monthly",lines:[{...rent,months}]}));
});
