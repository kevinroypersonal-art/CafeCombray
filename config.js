/*
 * ─────────────────────────────────────────────────────────────
 *  COMBRAY — Contenus du site
 * ─────────────────────────────────────────────────────────────
 *  Ce fichier est écrit par l'administration : cafecombray.com/admin
 *  (carte, horaires, fermetures, agenda, annonce, livres, contact).
 *  En cas de modification à la main, garder un JSON valide
 *  (guillemets doubles, pas de virgule après le dernier élément).
 * ─────────────────────────────────────────────────────────────
 */
window.COMBRAY = {
  "openingDate": "2026-10-13",
  "instagram": "cafecombray",
  "email": "bonjour@cafecombray.com",
  "phone": "",
  "hours": [
    {
      "days": [
        "mardi",
        "jeudi",
        "vendredi"
      ],
      "open": "09:00",
      "close": "17:30"
    },
    {
      "days": [
        "mercredi"
      ],
      "open": "09:00",
      "close": "17:00"
    },
    {
      "days": [
        "samedi",
        "dimanche"
      ],
      "open": "10:00",
      "close": "18:00"
    }
  ],
  "closures": [],
  "announcement": null,
  "menu": [
    {
      "title": "Cafés & spécialités",
      "sousTitre": "Arabica Yellow Bourbon du Brésil",
      "colonne": 1,
      "items": [
        {
          "name": "Espresso / Allongé",
          "price": "2,50"
        },
        {
          "name": "Double Espresso",
          "price": "3,20"
        },
        {
          "name": "Cappuccino",
          "price": "4,50",
          "description": "Espresso, lait et mousse onctueuse"
        },
        {
          "name": "Latte",
          "price": "4,80",
          "description": "Espresso, lait et fine mousse de lait"
        },
        {
          "name": "Flat White",
          "price": "4,80",
          "description": "Double espresso et fine couche de lait"
        },
        {
          "name": "Mocha",
          "price": "5,20",
          "description": "Espresso, chocolat et mousse de lait"
        },
        {
          "name": "Pumpkin Spice Latte",
          "price": "5,40",
          "description": "Espresso, lait et sirop de citrouille épicée"
        },
        {
          "name": "Cinnamon Latte",
          "price": "5,40",
          "description": "Espresso, lait et sirop de cannelle"
        }
      ]
    },
    {
      "title": "Thés",
      "sousTitre": "",
      "colonne": 1,
      "items": [
        {
          "name": "Earl Grey Impérial",
          "price": "3,80",
          "description": "Thé noir à la bergamote"
        },
        {
          "name": "Thé à la menthe",
          "price": "3,80"
        },
        {
          "name": "Jardin de Combray",
          "price": "3,80",
          "description": "Mélange aux fleurs"
        }
      ]
    },
    {
      "title": "Espace Matcha",
      "sousTitre": "Matcha premium Okumidori de Kagoshima",
      "colonne": 2,
      "items": [
        {
          "name": "Matcha Latte",
          "price": "6,00",
          "description": "Matcha et lait mousseux"
        },
        {
          "name": "Iced Matcha Vanille",
          "price": "6,30",
          "description": "Matcha glacé à la vanille"
        },
        {
          "name": "Usucha",
          "price": "5,70",
          "description": "Matcha traditionnel fouetté à l'eau"
        }
      ]
    },
    {
      "title": "Pâtisseries & Granola",
      "sousTitre": "",
      "colonne": 2,
      "items": [
        {
          "name": "Madeleines Combray",
          "price": "2,90"
        },
        {
          "name": "Cinnamon Roll",
          "price": "4,50"
        },
        {
          "name": "Cake à la pistache",
          "price": "4,50"
        },
        {
          "name": "Granola Bowl",
          "price": "6,50",
          "description": "Granola, noix et fruits de saison"
        }
      ]
    },
    {
      "title": "Formules gourmandes",
      "sousTitre": "",
      "colonne": 2,
      "items": [
        {
          "name": "Formule Proustienne",
          "price": "6,50",
          "description": "1 boisson au choix + 1 madeleine Combray"
        },
        {
          "name": "Formule Balzac",
          "price": "8,50",
          "description": "1 boisson au choix + 1 pâtisserie"
        },
        {
          "name": "Formule Zola",
          "price": "9,90",
          "description": "1 boisson au choix + 1 granola bowl"
        }
      ]
    }
  ],
  "menuNotes": [
    "Boissons à emporter : -50 %",
    "Lait d'avoine sans supplément",
    "Sirop vanille, noisette ou caramel + 0,60 € · Shot d'espresso supplémentaire + 0,70 €"
  ],
  "events": [],
  "books": [],
  "booksInfo": ""
};
