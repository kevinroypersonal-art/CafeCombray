-- Café Combray : données de gestion de l'administration (ventes SumUp agrégées, coûts et recettes, état de synchro).
-- Accès uniquement par le serveur (clé service_role, dans les fonctions Vercel /api) : RLS activé sans aucune
-- politique, donc ni la clé publique (anon) ni un utilisateur connecté ne lisent ces tables.
-- Aucune donnée personnelle : des totaux par jour, sans carte ni client.

create table if not exists public.sales_days (
  day        date primary key,
  ca         integer not null default 0,           -- encaissé TTC net des remboursements, en centimes
  refunds    integer not null default 0,           -- remboursements, en centimes
  tickets    integer not null default 0,           -- paiements réussis
  hours      jsonb   not null default '{}'::jsonb, -- { "9": [centimes, tickets], … } heure de Paris
  types      jsonb   not null default '{}'::jsonb, -- { "POS": centimes, "CASH": centimes, … }
  products   jsonb,                                -- { clé: { name, qty, ttc, ht } } ; null = pas encore lu
  updated_at timestamptz not null default now()
);

-- Documents versionnés (verrou optimiste : une écriture partie d'une version périmée est refusée).
--   'marges'     : TVA par défaut, ingrédients, coûts et recettes des produits
--   'sumup-etat' : où en est la synchronisation SumUp
create table if not exists public.admin_docs (
  id         text primary key,
  data       jsonb not null,
  version    integer not null default 1,
  updated_by text,
  updated_at timestamptz not null default now()
);

alter table public.sales_days enable row level security;
alter table public.admin_docs enable row level security;
revoke all on public.sales_days, public.admin_docs from anon, authenticated;

create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists sales_days_touch on public.sales_days;
create trigger sales_days_touch before update on public.sales_days for each row execute function public.touch_updated_at();
drop trigger if exists admin_docs_touch on public.admin_docs;
create trigger admin_docs_touch before update on public.admin_docs for each row execute function public.touch_updated_at();
