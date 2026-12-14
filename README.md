# Café Combray

Landing page du Café Combray, café librairie de littérature française, 3 rue de Moscou, 75008 Paris.

Site statique (HTML, CSS, JS), sans étape de build, hébergé sur Vercel.

- **Aperçu local (site + administration)** : `node scripts/dev.js` puis http://localhost:4173 et http://localhost:4173/admin/
  (mot de passe local : `combray-local-dev` ; « Publier » écrit directement `config.js` ; sans `SUMUP_API_KEY`, un faux
  SumUp fournit des ventes de démonstration, et les données de gestion vont dans `.data/`)
- **Tests** : `node --test tests/`

## Administration (`/admin`)

L'équipe met le site à jour sans toucher au code :

| Onglet | Rôle |
| --- | --- |
| **Accueil** | Ventes du jour (dont espèces), avancement du point mort du mois, statut en ce moment, horaires du jour, prochain événement, dernière publication ; liste « À faire » (produits épuisés, annonce expirée, événements ou fermetures passés, fermeture à venir sans annonce…) ; actions rapides ; les 7 prochains jours. |
| **Ventes** | CA HT (estimé : encaissé × part HT des ventes) et TTC, tickets, panier moyen, articles par ticket, comparés à la période précédente ; CA par jour ou par heure ; CA et marge par famille (boissons, pâtisserie & cuisine, formules, livres) ; ventes associées (boisson + pâtisserie, formules, livres) ; jour type ; affluence jour × heure les jours d'ouverture ; carte / espèces ; TVA collectée par taux ; produits vendus avec leur famille et leur marge. Source : SumUp. |
| **Marges** | Coût de revient de chaque produit (recette d'ingrédients ou coût saisi ; pour un livre, son prix d'achat HT), coût et repère par famille, marge unitaire et sur 30 jours ; rangement des catégories de la caisse en familles ; charges fixes mensuelles et point mort ; écarts de prix entre la carte du site et la caisse (hors suppléments). |
| **Ingrédients** | Prix d'achat HT (quantité et unité d'achat) : changer un prix met à jour toutes les recettes. |
| **Carte** | Rubriques, produits, prix, descriptions, ordre ; « Épuisé aujourd'hui » en un geste ; mentions en bas de carte. |
| **Horaires & fermetures** | Semaine type, fermetures exceptionnelles (affichées sous les horaires et dans le statut), date d'ouverture. |
| **Agenda** | Lectures, signatures, club de lecture : section « L'agenda » du site, masquée quand elle est vide. |
| **Librairie** | Modalités prêt / achat / échange, coups de cœur du libraire. |
| **Annonce** | Bandeau doré en haut du site, avec dates de début et de fin, aperçu et modèles. |
| **Contact & réseaux** | E-mail, téléphone, Instagram. |
| **Journal** | Chaque publication : qui, quand, quoi ; reprise d'une ancienne version. |

Fonctionnement : les modifications restent en brouillon (gardé sur l'appareil) jusqu'à « Publier ». La publication est
contrôlée (`content-model.js`, partagé par le site, l'admin et l'API), puis `api/admin/content.js` écrit `config.js` dans
le dépôt GitHub par un commit signé du prénom de la personne ; Vercel remet le site en ligne (environ une minute) et
l'admin confirme quand la nouvelle version est servie. Si quelqu'un a publié entre-temps, la publication est refusée
plutôt que d'écraser son travail.

### Ventes et marges (SumUp + Supabase)

- **SumUp** fournit les encaissements (`/v2.1/…/transactions/history`) et le détail des produits vendus
  (`/v1.0/…/sales`, non documenté publiquement : noms de champs lus avec tolérance dans `api/_lib/sumup.js`, à vérifier
  sur une vraie réponse). Lecture seule, avec la clé API du commerce.
- **Supabase** garde les totaux par jour (`sales_days`) et deux documents versionnés (`admin_docs` : `marges`,
  `sumup-etat`). Aucune donnée personnelle (ni carte ni client). RLS activé sans politique : seul le serveur, avec la
  clé `service_role`, y accède. Schéma : `supabase/migrations/`.
- **Synchronisation** (`api/_lib/sync.js`) par morceaux reprenables de 40 s : à l'ouverture de l'admin si les chiffres
  ont plus de 15 minutes, avec « Actualiser », et chaque nuit à 4 h UTC (`/api/cron/sumup`, Vercel Cron). La première
  lecture remonte `SUMUP_HISTORY_DAYS` jours (120 par défaut).
- **Calculs** : `sales-model.js`, partagé par l'API et l'admin. Prix HT = TTC ÷ (1 + TVA de la ligne SumUp, sinon la
  TVA par défaut de l'onglet Marges, 10 %).

Mise en place :

1. Supabase (projet `mtncqudesppoogecelha`) → SQL Editor : exécuter, dans l'ordre, tous les fichiers de
   `supabase/migrations/` (`20261214000000_gestion.sql`, puis `20261215000000_detail_ventes.sql`). Une nouvelle
   migration s'applique **avant** de déployer le code qui s'en sert.
2. SumUp → Paramètres → Développeurs → Clés API : créer une clé.
3. Vercel : ajouter les variables ci-dessous, puis redéployer.
4. Ouvrir /admin → Ventes → « Lancer la lecture ».

### Variables d'environnement Vercel

| Variable | Obligatoire | Rôle |
| --- | --- | --- |
| `ADMIN_PASSWORD` | oui | Mot de passe de l'équipe, 12 caractères au moins. Le changer déconnecte tout le monde. |
| `GITHUB_TOKEN` | oui | Jeton GitHub *fine-grained* limité au dépôt `CafeCombray`, permission **Contents : Read and write**. |
| `GITHUB_REPO` | non | `propriétaire/dépôt`, par défaut `kevinroypersonal-art/CafeCombray`. |
| `GITHUB_BRANCH` | non | Branche publiée par Vercel, par défaut `main`. |
| `ADMIN_SECRET` | non | Sel supplémentaire pour signer les sessions. |
| `SUPABASE_URL` | ventes | `https://mtncqudesppoogecelha.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | ventes | Supabase → Project Settings → API keys → `service_role` (secret, serveur uniquement). |
| `SUMUP_API_KEY` | ventes | Clé API SumUp du compte principal du commerce. |
| `CRON_SECRET` | ventes | 16 caractères au moins (`openssl rand -base64 32`) : Vercel l'envoie à la synchronisation de nuit. |
| `SUMUP_MERCHANT_CODE` | non | Évite un appel à `/me` à chaque synchronisation. |
| `SUMUP_HISTORY_DAYS` | non | Profondeur de la première lecture, 120 jours par défaut (800 au plus). |

## Contenus

Tout le contenu modifiable vit dans `config.js`, écrit par l'administration. Une modification à la main reste possible
tant que le fichier reste un JSON valide (`node --test tests/` le vérifie).
