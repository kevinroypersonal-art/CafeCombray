-- Chiffres par vente de chaque jour, lus dans l'API « sales » de SumUp (aucune donnée personnelle) :
-- { sales, items, cats: { catégorie: ventes }, combos: { "A|B|C": ventes }, vat: { "10": { ht, ttc } } }, montants en centimes.
-- null = pas encore lu. La synchronisation relit l'historique des produits pour le remplir.
alter table public.sales_days add column if not exists detail jsonb;
