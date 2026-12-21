/* Finances • accès direction temporaire, aucune donnée bancaire en stockage navigateur. */
(function () {
  "use strict";
  const A = window.CombrayAdmin, {h,button,head} = A;
  const endpoint = "/api/admin/finance";
  const euro = new Intl.NumberFormat("fr-FR",{style:"currency",currency:"EUR"});
  const money = n => n == null ? "—" : euro.format(n/100);
  const sum = (rows,key="amount") => rows.reduce((v,r)=>v+r[key],0);
  const short = day => day.slice(8)+"/"+day.slice(5,7);
  const current = () => A.today().slice(0,7);
  const hint = text => h("div",{class:"muted small"},text);
  const card = (...children) => h("div",{class:"card"},...children);
  const line = (name,val) => h("div",{class:"fin-line"},h("span",null,name),h("b",null,val));
  const stat = (title,n,sub) => h("div",{class:"stat"},h("div",{class:"stat__label"},title),
    h("div",{class:"stat__value"},money(n)),hint(sub));
  const alert = text => h("div",{class:"alert alert--info"},text);
  const option = (v,text,selected) => h("option",{value:v,selected},text);
  let data, timer, error, busy, generation = 0, month = current(), tab = "Synthèse", filter = "";
  function reset() {
    clearTimeout(timer);
    generation++;
    data = busy = error = null;
    tab = "Synthèse"; filter = ""; month = current();
  }
  A.HOOKS.logout.push(reset);
  function paint() {
    if (A.S.user && A.S.draft && A.tab() === "finances") A.render();
  }
  function lock() {
    reset(); data = {locked:true,configured:true}; paint();
    A.api("DELETE",endpoint,{}).catch(()=>{});
  }
  window.addEventListener("pagehide",()=>{ if (data?.expires) lock(); });
  document.addEventListener("visibilitychange",()=>{ if (data?.expires <= Date.now()) lock(); });

  async function load(method="GET", body) {
    if (busy) return;
    const run = generation;
    busy = true; error = null;
    if (data) paint();
    let refresh = false;
    try {
      const result = await A.api(method,endpoint,body);
      if (run !== generation) return;
      data = result;
      clearTimeout(timer);
      if (data.expires) {
        timer = setTimeout(lock, Math.max(0,data.expires-Date.now()));
        refresh = (method === "GET" || body?.action === "unlock") &&
          ["bank","payouts"].some(x=>data.ready[x] && (!data[x].at || Date.now()-Date.parse(data[x].at)>900000));
      }
    } catch (e) {
      if (run !== generation) return;
      if (e.message.includes("Accès direction") || e.conflict) data = null;
      error = e.message;
    } finally {
      if (run === generation) {
        busy = false; paint();
        if (refresh) load("POST",{action:"sync"});
      }
    }
  }
  function edit(details) {
    load("PUT",{...details,version:data.version,bankAt:data.bank.at,payoutAt:data.payouts.at});
  }
  function login() {
    if (!data.configured) return alert("Accès direction à configurer sur le serveur avant la première connexion.");
    const password = h("input",{type:"password",autocomplete:"current-password",required:true});
    const code = h("input",{inputmode:"numeric",pattern:"[0-9]{6}",maxlength:6,autocomplete:"one-time-code",required:true});
    return h("form",{class:"card fin-login",onsubmit:e=>{
      e.preventDefault(); load("POST",{action:"unlock",password:password.value,code:code.value});
    }},h("h2",null,"Accès direction"),h("p",{class:"muted small"},"L’accès se verrouille automatiquement après 15 minutes."),
    h("label",null,"Mot de passe direction",password),h("label",null,"Code à six chiffres de l’application",code),
    h("button",{class:"btn",disabled:busy},busy ? "Vérification…" : "Ouvrir les finances"));
  }

  function movements(rows) {
    if (!rows.length) return hint("Aucune opération pour cette sélection.");
    return rows.map(r=>{
      const category = h("select",{"aria-label":"Catégorie de "+r.label,disabled:busy},
        (r.amount > 0 ? data.credit : data.debit).map(c=>option(c,c,c===r.category)));
      const rule = h("input",{type:"checkbox"});
      const kind = h("select",{"aria-label":"Nature du coût de "+r.label,disabled:busy},
        option("","Selon la catégorie",!r.costOverride),
        data.costKinds.map(k=>option(k,k,r.costOverride===k)));
      const canRule = !r.sumup && r.label !== "Sans libellé";
      return h("details",{class:"fin-entry"},h("summary",null,
        h("span",null,short(r.day)," · ",r.label,hint([r.pending ? "En attente" : r.category,
          r.costKind,r.missing && "Justificatif manquant",r.lot && "Rapproché",r.sumup && !r.pid && "Référence à vérifier"].filter(Boolean).join(" · "))),
        h("b",{class:r.amount>0?"up":""},money(r.amount))),
        hint([data.bank.accounts.find(a=>a.id===r.account)?.name,r.pid && "PID"+r.pid,r.hint,
          r.rule && "Règle fournisseur · "+r.rule].filter(Boolean).join(" · ")),
        r.lot ? hint("Annulez le rapprochement avant de reclasser ce crédit.") : !r.pending && h("div",{class:"fin-edit"},
          category,canRule && h("label",null,rule," Appliquer au même libellé et sens, sauf corrections individuelles"),
          button("Enregistrer",()=>edit({action:"category",row:r.id,category:category.value,rule:canRule && rule.checked}),{disabled:busy})),
        canRule && r.rule && !r.pending && !r.lot && button("Retirer la règle",()=>edit({action:"category",row:r.id,category:"À classer",rule:true}),{disabled:busy}),
        r.costKind && r.category!=="Virement interne" && h("div",{class:"fin-edit"},kind,
          button("Appliquer à cette opération",()=>edit({action:"cost",row:r.id,kind:kind.value}),{disabled:busy})));
    });
  }

  function budget() {
    const lines=data.monthly;
    const {net,pending,gross}=data.budget;
    const total=net+pending;
    const list=h("div");
    function add(item={label:"",amount:0,basis:"HT",detail:""}) {
      const entry=h("div",{class:"fin-budget"},
        h("input",{name:"label",required:true,maxlength:70,placeholder:"Poste","aria-label":"Poste",value:item.label}),
        h("input",{name:"amount",required:true,type:"number",min:0,max:10000000,step:"0.01","aria-label":"Euros par échéance",value:item.amount/100}),
        h("select",{name:"months","aria-label":"Fréquence"},[1,3,6,12].map(n=>option(n,n===1?"Par mois":"Tous les "+n+" mois",n===(item.months||1)))),
        h("select",{name:"basis","aria-label":"Base"},["HT","Sans TVA","TTC","TTC provisionné","À confirmer"].map(k=>option(k,k,k===item.basis))),
        button("Retirer",()=>entry.remove()),h("input",{name:"detail",maxlength:180,"aria-label":"Justification",placeholder:"Source et période",value:item.detail}));
      list.append(entry);
    }
    lines.forEach(add);
    return card(h("h2",null,"Charges fixes mensualisées"),
      hint("Budget indépendant des débits Qonto. Le TTC provisionné est inclus à titre provisoire, sans déduire de TVA. Les autres montants TTC restent à part."),
      lines.map(x=>h("div",null,line(x.label+" · "+x.basis,money(Math.round(x.amount/(x.months||1)))+" / mois"),
        x.months>1 && hint(money(x.amount)+(x.basis.startsWith("TTC")?" TTC":"")+" tous les "+x.months+" mois"),hint(x.detail))),
      line("Sous-total HT et sans TVA",money(net)),
      pending>0 && line("Provisions incluses",money(pending)),
      pending>0 && line("Budget mensuel provisoire",money(total)),
      line("TTC hors budget",money(gross)),
      total>0 && button(pending?"Reporter dans Marges":"Reporter le sous-total dans Marges",()=>A.stageFixedBudget(total,pending>0),{disabled:busy}),
      total>0 && hint("Seul le total est repris dans le brouillon de l’équipe, à la place du budget actuel. Vérifiez-le avant d’enregistrer."),
      h("details",{class:"fin-entry"},h("summary",null,"Modifier les mensualités"),
        hint("Saisissez le montant complet de chaque échéance en euros, puis sa fréquence et sa base de TVA."),
        h("form",{onsubmit:e=>{
          e.preventDefault();
          const next=[...list.children].map(el=>{
            const value=key=>el.querySelector('[name="'+key+'"]').value;
            return {label:value("label"),amount:Math.round(Number(value("amount"))*100),months:Number(value("months")),basis:value("basis"),detail:value("detail")};
          });
          edit({action:"monthly",lines:next});
        }},list,h("div",{class:"fin-edit"},button("+ Ajouter un poste",()=>add()),h("button",{class:"btn",disabled:busy},"Enregistrer la base")))));
  }

  function costs(rows) {
    const totals=data.costMonths[month]||{};
    const fixed=totals.Fixe||0, variable=totals.Variable||0;
    const refunds=rows.filter(r=>r.costKind && r.amount>0);
    return [
      h("div",{class:"stats"},stat("Fixes réglés",fixed,"Au débit, remboursements déduits"),
        stat("Achats variables",variable,"Stocks et consommables compris"),
        stat("Coûts courants",fixed+variable,"Flux nets du mois sélectionné")),
      hint("Montants bancaires à la date de règlement. Les achats de stock ne sont pas déduits à nouveau des marges par recette. Les échéances lissées ci-dessous ne s’ajoutent pas aux flux."),
      refunds.length>0 && hint("Remboursements ventilés dans les rubriques du mois · "+money(sum(refunds))),
      data.costKinds.map(kind=>{
        const items=rows.filter(r=>r.costKind===kind);
        const categories=[...new Set(items.map(r=>r.category))];
        return card(line(h("h2",null,kind+" · "+items.length),money(totals[kind]||0)),
          !items.length && hint("Aucune opération."),
          categories.map(c=>{
            const group=items.filter(r=>r.category===c);
            return h("details",{class:"fin-entry"},h("summary",null,h("span",null,c+" · "+group.length),h("b",null,money(-sum(group)))),movements(group));
          }));
      }),budget(),recurring(rows.filter(r=>r.amount<0 && r.costKind==="Fixe"))
    ];
  }

  function recurring(outgoing) {
    // Une dépense unique chaque mois sur trois mois consécutifs, à 5 % près.
    const start = month+"-01";
    const previous = window.CombraySales.addDays(start,-1).slice(0,7);
    const before = window.CombraySales.addDays(previous+"-01",-1).slice(0,7);
    if (data.bank.from > before+"-01") return null;
    const groups = new Map();
    for (const r of data.rows) {
      if (r.pending || r.amount >= 0 || r.category === "Virement interne" || r.label === "Sans libellé") continue;
      const key = r.label.toLowerCase();
      if (!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(r);
    }
    const items = outgoing.filter(r=>{
      const group = groups.get(r.label.toLowerCase());
      return [month,previous,before].every(m=>{
        const matches = group.filter(v=>v.day.startsWith(m));
        return matches.length===1 && Math.abs(matches[0].amount-r.amount)<=Math.abs(r.amount)*0.05;
      });
    });
    if (!items.length) return null;
    return card(h("h2",null,"Paiements récurrents possibles"),hint("Un débit par mois sur trois mois consécutifs, à 5 % près. Le budget des marges reste inchangé."),
      items.map(r=>line(r.label,money(-r.amount))));
  }

  function overview(rows, pending, incoming, outgoing, sales) {
    const groups = new Map();
    for (const r of rows.filter(r=>r.amount<0)) groups.set(r.category,(groups.get(r.category)||0)-r.amount);
    const total = [...groups.values()].reduce((a,b)=>a+b,0);
    const sumup = incoming.filter(r=>r.category==="Versement SumUp");
    return [
      h("div",{class:"grid2"},card(h("h2",null,"Trésorerie aujourd’hui"),
        data.bank.accounts.map(a=>line(a.name,money(a.balance))),
        line("Débits en attente",money(sum(pending.filter(r=>r.amount<0)))),
        line("Crédits en attente",money(sum(pending.filter(r=>r.amount>0)))),
        hint("Solde au dernier relevé, hors espèces. Les opérations en attente sont présentées séparément.")),
      card(h("h2",null,"Encaissements du mois"),
        line("Ventes SumUp TTC",money(sales.length ? sum(sales,"ca") : null)),
        line("Dont espèces",money(sales.length ? sum(sales,"cash") : null)),
        line("Versements reçus",money(sum(sumup))),
        line("Recettes hors caisse",money(sum(incoming.filter(r=>r.category==="Recette hors caisse")))),
        hint("Les versements peuvent inclure des ventes du mois précédent. Les recettes hors caisse sont confirmées manuellement."))),
      card(h("h2",null,"Répartition des débits"),hint("Tous les débits réglés, y compris les transferts. Sélectionnez un poste pour voir ses mouvements."),
        !total && hint("Aucun débit enregistré."),
        [...groups].sort((a,b)=>b[1]-a[1]).map(([category,n])=>
          h("button",{class:"fin-bar",onclick:()=>{tab="Mouvements";filter=category;paint();}},
            line(category,money(n)),h("span",null,h("i",{style:"width:"+(n*100/total)+"%"}))))),
      recurring(outgoing),
      card(h("h2",null,"Principaux fournisseurs et bénéficiaires"),
        Object.entries(outgoing.reduce((totals,r)=>{totals[r.label]=(totals[r.label]||0)-r.amount;return totals;},Object.create(null)))
          .sort((a,b)=>b[1]-a[1]).slice(0,6).map(([label,n])=>line(label,money(n))),
        !outgoing.length && hint("Aucune sortie sur cette période."))
    ];
  }

  function matching(rows) {
    const bank = rows.filter(r=>r.category==="Versement SumUp");
    const lots = data.lots.filter(l=>l.day.startsWith(month));
    const ok = lots.filter(l=>!l.failed);
    const unmatched = bank.filter(r=>!r.lot);
    const unknown = rows.filter(r=>r.sumup && r.category==="À classer");
    return [
      !data.payouts.at && alert("Rapprochement indisponible. Les entrées Qonto restent consultables."),
      h("div",{class:"stats"},stat("Reçus sur Qonto",sum(bank),"Date de règlement"),
        stat("Rapprochés",sum(bank.filter(r=>r.lot)),"Sur les crédits du mois"),
        stat("Frais SumUp",data.payouts.at ? sum(ok,"fee") : null,"Par date de versement")),
      unknown.length>0 && card(h("h2",null,"Libellés SumUp à confirmer"),hint("Le libellé seul ne garantit pas un versement. Vérifiez le justificatif avant de classer ces crédits."),movements(unknown)),
      card(h("h2",null,"Crédits à rapprocher · "+unmatched.length),movements(unmatched)),
      data.payouts.at && card(h("h2",null,"Lots SumUp · "+lots.length),
        hint("Rapprochement automatique sur une référence PID unique et un montant exact, frais inclus ou déjà retenus. Les déductions demandent une vérification."),
        !lots.length && hint("Aucun lot sur cette période."),
        lots.map(l=>{
          const bankRow = data.rows.find(r=>r.id===l.bank);
          const choice = h("select",{"aria-label":"Crédit Qonto pour "+l.ref},option("","Choisir un crédit…",true),
            (l.choices||[]).map(id=>{
              const r=data.rows.find(x=>x.id===id);
              return option(id,short(r.day)+" · "+r.label+" · "+money(r.amount)+(r.pid?" · PID"+r.pid:""));
            }));
          const state = l.failed ? "Échec" : l.bank ? (l.manual?"Validé":"Rapproché")+" le "+short(bankRow.day) :
            l.review || l.choices?.length || window.CombraySales.daysBetween(l.day,A.today())>4 ? "À vérifier" : "En transit";
          return h("details",{class:"fin-entry"},h("summary",null,h("span",null,short(l.day)," · ",l.ref||"Référence absente",hint(state)),h("b",null,money(l.amount-l.deductions))),
            line("Frais communiqués",money(l.fee)),line("Déductions",money(l.deductions)),
            l.observed != null && line("Crédit portant ce PID",money(l.observed)),
            l.bank && line("Reçu sur Qonto",money(l.received)),
            l.bank && l.fee!==0 && hint(l.received===l.amount-l.deductions ? "Montant du lot déjà net de frais." : "Frais retenus sur le montant du lot."),
            l.bank ? button("Annuler le rapprochement",()=>edit({action:"unlink",lot:l.id}),{disabled:busy}) :
            !l.failed && (l.choices.length ? h("div",{class:"fin-edit"},choice,button("Confirmer",()=>{
              if (choice.value) edit({action:"link",lot:l.id,row:choice.value});
            },{disabled:busy})) : hint("Aucun crédit SumUp libre de montant compatible à dix jours près.")));
        }))
    ];
  }

  function renderData() {
    const {bank, payouts, ready} = data;
    const months = new Set([current(),...data.rows.map(r=>r.day.slice(0,7)),...data.lots.map(l=>l.day.slice(0,7)),month]);
    const rows = data.rows.filter(r=>r.day.startsWith(month) && !r.pending);
    const pending = data.rows.filter(r=>r.pending);
    const external = rows.filter(r=>r.category !== "Virement interne");
    const incoming = external.filter(r=>r.amount>0), outgoing = external.filter(r=>r.amount<0);
    const sales = Object.entries(data.sales).filter(([day])=>day.startsWith(month)).map(([,s])=>s);
    const todo = rows.filter(r=>r.category==="À classer" || r.missing);
    const tabs = ["Synthèse","Coûts","Mouvements","À vérifier","Rapprochement"];
    const status = (name,src,ok) => name+" · "+(ok ? src.at ? A.ago(src.at) : "Pas encore lu" : "Non configuré")+(src.error?" · "+src.error:"");
    const choices = ["Tout","Entrées","Sorties","En attente","Justificatifs manquants",...new Set([...data.debit,...data.credit])];
    const visible = filter==="En attente" ? pending : rows.filter(r=>!filter || filter==="Tout" ||
      filter==="Entrées" && r.amount>0 || filter==="Sorties" && r.amount<0 ||
      filter==="Justificatifs manquants" && r.missing || r.category===filter);
    return [
      h("div",{class:"fin-tools"},h("select",{"aria-label":"Mois",disabled:busy,onchange:e=>{month=e.target.value;paint();}},
        [...months].sort().reverse().map(m=>option(m,new Date(m+"-01T12:00:00Z").toLocaleDateString("fr-FR",{year:"numeric",month:"long"}),m===month))),
        button(busy?"Lecture…":"Actualiser",()=>load("POST",{action:"sync"}),{disabled:busy}),
        hint(status("Qonto",bank,ready.bank)+" · "+status("SumUp",payouts,ready.payouts))),
      (bank.error || payouts.error) && alert("Import incomplet. Les dernières données disponibles restent affichées."),
      !bank.at ? [alert(ready.bank ? "En attente du premier import bancaire." : "Configurez les identifiants Qonto côté serveur."),
        data.monthly.length>0 && budget()] : [
        bank.from>month+"-01" && alert("Historique partiel, disponible depuis le "+short(bank.from)+"."),
        h("div",{class:"stats"},stat("Entrées",sum(incoming),"Crédits réglés"),stat("Sorties",-sum(outgoing),"Débits réglés"),
          stat("Variation",sum(external),"Hors virements internes classés")),
        sum(rows)!==sum(external) && alert("Les virements internes classés présentent un solde de "+money(sum(rows)-sum(external))+". Vérifiez les deux côtés du transfert. Variation bancaire totale de "+money(sum(rows))+"."),
        h("nav",{class:"fin-tabs","aria-label":"Finances"},tabs.map(t=>button(t+(t==="À vérifier"?" ("+todo.length+")":""),()=>{tab=t;filter="";paint();},{cls:tab===t?"btn--gold":"btn--light"}))),
        tab==="Synthèse" ? overview(rows,pending,incoming,outgoing,sales) :
        tab==="Coûts" ? costs(rows) :
        tab==="Rapprochement" ? matching(rows) :
        tab==="À vérifier" ? card(h("h2",null,"Opérations sans catégorie ou sans justificatif requis"),movements(todo)) :
        card(h("div",{class:"fin-tools"},h("h2",null,"Mouvements"),h("select",{"aria-label":"Filtrer",onchange:e=>{filter=e.target.value;paint();}},
          choices.map(v=>option(v,v,v===filter)))),filter==="En attente" && hint("Toutes périodes confondues."),movements(visible))
      ]
    ];
  }
  A.VIEWS.finances = function () {
    if (!data && !busy && !error) load();
    return [head("Finances","Compte bancaire et versements du café",data?.expires && button("Verrouiller",lock)),
      error && h("div",{class:"alert alert--error",role:"alert"},error," ",button("Recharger",()=>load())),
      !data ? busy && hint("Chargement…") : data.locked ? login() : renderData()];
  };
})();
