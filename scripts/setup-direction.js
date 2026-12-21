#!/usr/bin/env node
"use strict";
// À exécuter une seule fois dans un terminal privé. Ne jamais afficher ces valeurs dans le site.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const dir = path.join(require("node:os").homedir(), ".config", "cafe-combray");
const file = path.join(dir, "direction.env");
fs.mkdirSync(dir,{ recursive:true, mode:0o700 });
const secret = [...crypto.randomBytes(32)].map(n => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[n % 32]).join("");
const password = crypto.randomBytes(24).toString("base64url");
fs.writeFileSync(file, "FINANCE_PASSWORD="+password+"\nFINANCE_TOTP_SECRET="+secret+"\n", { flag:"wx", mode:0o600 });
console.log("Accès créé dans",file);
console.log("Conservez le mot de passe dans votre gestionnaire et ajoutez la clé TOTP dans votre application d’authentification (6 chiffres, 30 secondes).");
if (process.stdout.isTTY) console.log("Mot de passe direction",password,"\nClé TOTP",secret);
