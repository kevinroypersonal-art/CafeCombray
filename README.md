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
| **Accueil** | Ventes du jour (dont espèces), avancement du point mort du mois, statut en ce moment, horaires du jour, prochain événement ; liste « À faire » (produits épuisés, annonce expirée, événements ou fermetures passés, fermeture à venir sans annonce…) ; actions rapides ; les 7 prochains jours. |
| **Ventes** | CA HT (estimé : encaissé × part HT des ventes) et TTC, tickets, panier moyen, articles par ticket, comparés à la période précédente ; CA par jour ou par heure ; CA et marge par famille (boissons, pâtisserie & cuisine, formules, livres) ; ventes associées (boisson + pâtisserie, formules, livres) ; jour type ; affluence jour × heure les jours d'ouverture ; carte / espèces ; TVA collectée par taux ; produits vendus avec leur famille et leur marge. Source : SumUp. |
| **Finances** | Trésorerie Qonto, crédits et débits par mois, justificatifs manquants, règles par fournisseur, recettes hors caisse et rapprochement des versements SumUp. |
| **Marges** | Coût de revient de chaque produit (recette d'ingrédients ou coût saisi ; pour un livre, son prix d'achat HT), coût et repère par famille, marge unitaire et sur 30 jours ; rangement des catégories de la caisse en familles ; suivi mensuel du CA HT cumulé et des trois seuils de rentabilité ; écarts de prix entre la carte du site et la caisse (hors suppléments). |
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
  `sumup-etat`). Les agrégats de ventes ne contiennent ni carte ni client. Les documents Finances peuvent contenir des libellés bancaires confidentiels. RLS activé sans politique : seul le serveur, avec la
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

### Finances (Qonto et versements SumUp)

Toute personne connectée à l’administration peut ouvrir **Gestion → Finances** et modifier les données financières. Sur un poste partagé, utiliser **Se déconnecter** avant de partir. Les corrections s’enregistrent immédiatement, indépendamment de la publication du site.

#### Configurer les imports

1. Dans [Qonto → Intégrations et partenariats → Clé API](https://docs.qonto.com/guides/authentication/api-key), récupérer l’identifiant API et la clé secrète du café. Les appels Qonto sont limités à GET sur l’organisation et les transactions. Le connecteur utilise le compte principal actif en euros par défaut.
2. En production, renseigner sur **Vercel → projet du café → Settings → Environment Variables → Production** les deux variables obligatoires Qonto du tableau ci-dessous. Conserver `SUMUP_API_KEY`, `CRON_SECRET` et la configuration Supabase existants. Redéployer pour prendre les valeurs en compte. Ne rien inscrire dans le dépôt, le navigateur, les journaux ou la configuration publique. Le stockage utilise la table privée `admin_docs` existante, sans migration supplémentaire.
3. En local uniquement, enregistrer les variables Qonto dans `~/.config/cafe-combray/qonto.env` et, si disponible, la clé SumUp dans `~/.config/cafe-combray/sumup.env` (une variable par ligne, fichiers de permissions 600). Lancer `node scripts/dev.js --finance` avec Node 22 ou supérieur. Ce mode écoute uniquement sur localhost et utilise le dossier privé `~/.config/cafe-combray/data/`, indépendamment de Supabase et des données de démonstration. Sans clé SumUp, les versements restent indisponibles.
4. Contrôler le solde de chaque compte et un mois clos avec les relevés Qonto et SumUp, notamment le montant net, les frais et les déductions. Les montants des ventes suivent la synchronisation distincte de l’onglet Ventes.

#### Lecture et contrôle

- **Finances → Coûts** présente les débits réglés du mois. La catégorie propose une nature de coût. Une correction par opération est prioritaire. Les remboursements fournisseur identifiés diminuent la rubrique choisie le mois de leur crédit. Les autres encaissements sont exclus. Les virements internes et les équipements apparaissent hors budget courant.
- Les charges mensualisées sont une base de travail de la direction. Les montants TTC dont la TVA reste à ventiler sont isolés. Le bouton de report copie uniquement le sous-total HT et sans TVA dans le brouillon de Marges. Valider ce montant remplace le budget précédent. Le point mort reste masqué si les charges sont partielles ou si moins de 60 % des ventes HT sont chiffrées.
- **Marges** applique les coûts aux quantités vendues sur trente jours complets. Pour une fabrication maison, renseigner la recette entière et son nombre de portions vendables. Pour une boisson, conserver une portion. Les achats de stock Qonto ne se déduisent pas une seconde fois. Les règles, les corrections et les mensualités restent dans le document privé `finance-notes`. Les fiches de prix et les recettes sont accessibles à l’équipe dans `marges`.
- Dans **Marges → Réglages**, saisir les charges fixes mensuelles hors salaire de la gérante et remboursement du capital. Le deuxième seuil ajoute un soixantième du capital total, sans intérêts. Le troisième ajoute aussi le coût mensuel de la gérante, cotisations comprises. Chaque seuil de CA HT correspond au montant à couvrir divisé par le taux de marge brute des 30 derniers jours complets. Un montant laissé vide masque les seuils qui en dépendent.
- Le graphique **Seuils de rentabilité** repart de zéro le premier du mois. La courbe en pointillés prolonge le cumul du jour à partir de demain, au rythme moyen par jour d’ouverture sur les sept derniers jours complets. Les fermetures prévues sont exclues. Pour un mois clos, le calcul reprend les coûts et charges actuels avec les ventes des 30 jours se terminant le dernier jour du mois choisi. Seules les dates de franchissement observées sont alors affichées.
- À l’ouverture de Finances, les sources configurées sont actualisées si la dernière lecture date de plus de 15 minutes. Un bouton relance l’import. La tâche de nuit `/api/cron/finance` s’exécute à 4 h 30 UTC pour les sources configurées. L’historique glissant porte sur 120 jours. Après un premier import paginé, Qonto est relu par date de modification avec cinq minutes de recouvrement. Le curseur et les mouvements sont enregistrés ensemble. Une panne conserve la dernière lecture réussie de la source.
- Les documents privés `finance-bank`, `finance-payouts` et `finance-notes` séparent les mouvements, les lots et les corrections. Les corrections persistent après réimport. Les règles suivent le libellé et le sens du mouvement, avec priorité aux corrections individuelles. Le connecteur ne stocke ni IBAN, ni carte, ni note libre, ni pièce jointe. Les libellés peuvent identifier une personne. Réserver les accès Supabase et les sauvegardes à la direction.
- Seuls les mouvements réglés entrent dans les flux du mois, selon l’heure de Paris. Les soldes et opérations en attente sont ceux du dernier import. Classer les deux côtés d’un virement interne. Une recette hors caisse doit être confirmée et reste distincte des ventes. Un dépôt d’espèces ou un versement de terminal ne génère pas une seconde vente. Une variation bancaire ne mesure pas le résultat.
- Les [versements SumUp](https://developer.sumup.com/api/payouts/list/) sont regroupés par date et référence. Pour un rapprochement automatique, il faut une référence PID unique de chaque côté, une différence de date de dix jours au plus, un lot réussi sans déduction et un montant égal au crédit, directement ou après retrait des frais. Les écarts, déductions, échecs et doublons restent à contrôler. Les crédits sans PID sont à classer manuellement. Un crédit classé « Versement SumUp » peut être associé au lot compatible puis détaché. Les frais ne génèrent jamais de débit supplémentaire.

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
| `QONTO_LOGIN` | finances | Identifiant API de l’organisation. |
| `QONTO_SECRET_KEY` | finances | Clé secrète API Qonto, serveur uniquement. |
| `QONTO_ACCOUNT_IDS` | non | Identifiants des comptes actifs EUR à inclure, séparés par des virgules. |
| `SUMUP_API_KEY` | ventes et rapprochement | Clé API SumUp du compte principal du commerce. |
| `CRON_SECRET` | ventes | 16 caractères au moins (`openssl rand -base64 32`) : Vercel l'envoie à la synchronisation de nuit. |
| `SUMUP_MERCHANT_CODE` | non | Évite un appel à `/me` à chaque synchronisation. |
| `SUMUP_HISTORY_DAYS` | non | Profondeur de la première lecture, 120 jours par défaut (800 au plus). |

## Contenus

Tout le contenu modifiable vit dans `config.js`, écrit par l'administration. Une modification à la main reste possible
tant que le fichier reste un JSON valide (`node --test tests/` le vérifie).
