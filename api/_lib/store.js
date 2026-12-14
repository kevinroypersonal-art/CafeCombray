"use strict";
// Où vit config.js. En production : dans le dépôt GitHub (chaque publication est un commit, que Vercel met en ligne).
// En local (sans GITHUB_TOKEN, hors Vercel) : le fichier config.js du dossier, et un journal dans .admin-journal.local.json.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { httpError } = require("./http");

const FILE = "config.js";
const ROOT = path.join(__dirname, "..", "..");
const LOCAL_JOURNAL = path.join(ROOT, ".admin-journal.local.json");

function mode() {
  if (process.env.GITHUB_TOKEN) return "github";
  if (process.env.VERCEL) throw httpError(503, "Publication non configurée : ajoutez GITHUB_TOKEN dans les variables d'environnement Vercel.");
  return "local";
}

/* ── GitHub ── */
const repo = () => process.env.GITHUB_REPO || "kevinroypersonal-art/CafeCombray";
const branch = () => process.env.GITHUB_BRANCH || "main";

async function gh(pathname, init) {
  const res = await fetch("https://api.github.com/repos/" + repo() + pathname, {
    ...init,
    headers: {
      Authorization: "Bearer " + process.env.GITHUB_TOKEN, Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "combray-admin", ...(init && init.body ? { "Content-Type": "application/json" } : {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  if (res.status === 409 || (res.status === 422 && /sha/i.test(body.message || ""))) {
    throw httpError(409, "Le site a été modifié entre-temps. Rechargez pour repartir de la dernière version.", { conflict: true });
  }
  if (res.status === 404 && init && init.notFoundOk) return null;
  if (!res.ok) throw Object.assign(new Error("GitHub " + res.status + " : " + (body.message || "")), { status: 502 });
  return body;
}

/* ── Interface commune ── */

/** { text, version } de config.js, à la dernière version ou à une version du journal. */
async function read(at) {
  if (mode() === "github") {
    if (at && !/^[0-9a-f]{40}$/.test(at)) throw httpError(400, "Version inconnue.");
    const file = await gh("/contents/" + FILE + "?ref=" + encodeURIComponent(at || branch()), { notFoundOk: true });
    if (!file) throw httpError(404, "Version introuvable.");
    return { text: Buffer.from(file.content, "base64").toString("utf8"), version: file.sha };
  }
  if (at) {
    const entry = readLocalJournal().find(e => e.id === at);
    if (!entry) throw httpError(404, "Version introuvable.");
    return { text: entry.text, version: null };
  }
  const text = fs.readFileSync(path.join(ROOT, FILE), "utf8");
  return { text, version: hash(text) };
}

/** Écrit config.js si personne ne l'a changé depuis `base` ; renvoie la nouvelle version. */
async function write(text, base, author, changes) {
  const message = "Admin (" + author + ") : " + (changes.length === 1 ? changes[0] : changes.length + " changements") +
    (changes.length > 1 ? "\n\n" + changes.map(c => "- " + c).join("\n") : "");
  if (mode() === "github") {
    const out = await gh("/contents/" + FILE, {
      method: "PUT",
      body: JSON.stringify({ message, content: Buffer.from(text, "utf8").toString("base64"), sha: base, branch: branch() }),
    });
    return { version: out.content.sha, commit: out.commit.sha };
  }
  const current = fs.readFileSync(path.join(ROOT, FILE), "utf8");
  if (hash(current) !== base) throw httpError(409, "Le site a été modifié entre-temps. Rechargez pour repartir de la dernière version.", { conflict: true });
  fs.writeFileSync(path.join(ROOT, FILE), text);
  const journal = readLocalJournal();
  const id = crypto.randomBytes(20).toString("hex");
  journal.unshift({ id, date: new Date().toISOString(), message, text });
  fs.writeFileSync(LOCAL_JOURNAL, JSON.stringify(journal.slice(0, 50), null, 1));
  return { version: hash(text), commit: id };
}

/** Les dernières publications : qui, quand, quoi. */
async function journal() {
  const parseEntry = (id, date, message, fallbackAuthor) => {
    const [first, ...rest] = message.split("\n");
    const m = /^Admin \((.+?)\) : (.*)$/.exec(first);
    const lines = rest.map(l => l.replace(/^- /, "").trim()).filter(Boolean);
    return { id, date, author: m ? m[1] : fallbackAuthor, viaAdmin: !!m, changes: m ? (lines.length ? lines : [m[2]]) : [first] };
  };
  if (mode() === "github") {
    const commits = await gh("/commits?path=" + FILE + "&sha=" + encodeURIComponent(branch()) + "&per_page=40");
    return commits.map(c => parseEntry(c.sha, c.commit.author.date, c.commit.message, c.commit.author.name));
  }
  return readLocalJournal().map(e => parseEntry(e.id, e.date, e.message, "?"));
}

function readLocalJournal() {
  try { return JSON.parse(fs.readFileSync(LOCAL_JOURNAL, "utf8")); } catch { return []; }
}
function hash(text) { return crypto.createHash("sha1").update(text).digest("hex"); }

module.exports = { read, write, journal, mode };
