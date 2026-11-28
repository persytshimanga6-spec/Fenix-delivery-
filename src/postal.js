// Codes postaux de toute la RDC (données du portail ocpt.cd) : 26 provinces, 166 villes / territoires, 2123 quartiers.
// Le fichier SQL est chargé tel quel au démarrage (seulement s'il a changé). Les codes sont du TEXTE, jamais des nombres.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { db, setting } from './db.js';

export const POSTAL_SEED = process.env.POSTAL_SEED_FILE
  || path.join(path.dirname(fileURLToPath(import.meta.url)), 'data', 'fenix-postal-codes-rdc-seed.sql');
/**
 * Clé de comparaison d'une commune de Kinshasa (sans accents, majuscules, sans espaces ni tirets).
 * ocpt.cd écrit 2 communes autrement que Fenix : LINGAWALA = Lingwala, KINSENSO = Kisenso.
 */
export const COMMUNE_ALIASES = { LINGAWALA: 'LINGWALA', KINSENSO: 'KISENSO' };
export function communeKey(v) {
  const k = String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return COMMUNE_ALIASES[k] || k;
}
const TABLES = ['postal_provinces', 'postal_villes', 'postal_quartiers'];
const REQUIRED = {
  postal_provinces: ['code', 'nom'],
  postal_villes: ['id', 'province_code', 'nom', 'kind'],
  postal_quartiers: ['id', 'province_code', 'ville_id', 'commune', 'nom', 'code_postal', 'bureau']
};
const exists = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
export const postalReady = () => TABLES.every(exists) && db.prepare('SELECT COUNT(*) n FROM postal_quartiers').get().n > 0;
export const postalCounts = () => (TABLES.every(exists)
  ? Object.fromEntries(TABLES.map((t) => [t.replace('postal_', ''), db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n])) : null);

/**
 * Sécurité : le fichier ne doit toucher QUE les tables postal_*. Toute autre table, ATTACH, PRAGMA… : refusé.
 * (Le texte entre apostrophes est ignoré pour cette vérification : les noms de quartiers ne gênent pas.)
 */
export function checkSeedSql(sql) {
  const code = sql.replace(/'(?:[^']|'')*'/g, "''").replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  if (/\b(ATTACH|DETACH|PRAGMA|VACUUM|TRIGGER|VIEW)\b/i.test(code)) throw new Error('Fichier des codes postaux refusé : instruction interdite');
  const re = /\b(?:TABLE(?:\s+IF\s+(?:NOT\s+)?EXISTS)?|INTO|FROM|UPDATE|INDEX(?:\s+IF\s+NOT\s+EXISTS)?\s+\w+\s+ON|REFERENCES|JOIN)\s+["`[]?(\w+)/gi;
  let m;
  while ((m = re.exec(code))) {
    if (!/^postal_/i.test(m[1])) throw new Error(`Fichier des codes postaux refusé : il touche la table « ${m[1]} »`);
  }
}

/** Charge le fichier (s'il existe et a changé). Renvoie les nombres de lignes, ou null s'il n'y a pas de fichier. */
export function loadPostalSeed(file = POSTAL_SEED, { force = false, log = console.log } = {}) {
  if (!fs.existsSync(file)) {
    if (!postalReady()) log(`Codes postaux : fichier absent (${path.basename(file)}) — listes de codes postaux indisponibles.`);
    return null;
  }
  const sql = fs.readFileSync(file, 'utf8');
  const sha = crypto.createHash('sha256').update(sql).digest('hex');
  if (!force && postalReady() && setting('postal_seed_sha') === sha) return postalCounts();
  checkSeedSql(sql);
  db.transaction(() => {
    db.exec(sql);
    for (const [t, cols] of Object.entries(REQUIRED)) {
      if (!exists(t)) throw new Error(`Codes postaux : table ${t} absente du fichier`);
      const have = db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
      const miss = cols.filter((c) => !have.includes(c));
      if (miss.length) throw new Error(`Codes postaux : colonnes manquantes dans ${t} : ${miss.join(', ')}`);
    }
    db.exec('CREATE INDEX IF NOT EXISTS postal_q_code ON postal_quartiers(code_postal); CREATE INDEX IF NOT EXISTS postal_q_ville ON postal_quartiers(ville_id, commune)');
    db.prepare("INSERT INTO settings (key, value) VALUES ('postal_seed_sha', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(sha);
  })();
  const n = postalCounts();
  log(`Codes postaux chargés : ${n.provinces} provinces, ${n.villes} villes / territoires, ${n.quartiers} quartiers.`);
  return n;
}

// ----- Lectures (formulaire de réservation, recherche inverse) -----
const need = () => { if (!postalReady()) { const e = new Error('Codes postaux pas encore chargés'); e.status = 503; throw e; } };
export function provinces() { need(); return db.prepare('SELECT code, nom FROM postal_provinces ORDER BY nom').all(); }
export function villes(province) {
  need();
  return db.prepare('SELECT id, nom, kind FROM postal_villes WHERE province_code = ? ORDER BY nom').all(String(province || ''));
}
export function communes(villeId) {
  need();
  return db.prepare('SELECT DISTINCT commune FROM postal_quartiers WHERE ville_id = ? ORDER BY commune').all(Number(villeId)).map((x) => x.commune);
}
/** Quartiers d'une commune. Si un nom apparaît 2 fois (2 codes différents), le code est ajouté au nom pour choisir. */
export function quartiers(villeId, commune) {
  need();
  const rows = db.prepare('SELECT id, nom, code_postal FROM postal_quartiers WHERE ville_id = ? AND commune = ? ORDER BY nom, code_postal')
    .all(Number(villeId), String(commune || ''));
  const count = rows.reduce((m, r) => m.set(r.nom, (m.get(r.nom) || 0) + 1), new Map());
  return rows.map((r) => ({ ...r, code_postal: String(r.code_postal), label: count.get(r.nom) > 1 ? `${r.nom} — ${r.code_postal}` : String(r.nom) }));
}
const PLACE = `SELECT q.id, q.code_postal, q.nom quartier, q.commune, q.bureau, v.id ville_id, v.nom ville, v.kind ville_kind, p.code province_code, p.nom province
  FROM postal_quartiers q JOIN postal_villes v ON v.id = q.ville_id JOIN postal_provinces p ON p.code = q.province_code`;
/** Recherche inverse : TOUS les lieux qui ont ce code (certains codes sont partagés par 2 quartiers). */
export function byCode(code) {
  need();
  const c = String(code || '').replace(/\D/g, '');
  if (c.length < 3) return [];
  return db.prepare(`${PLACE} WHERE q.code_postal = ? ORDER BY v.nom, q.commune, q.nom`).all(c).map((x) => ({ ...x, code_postal: String(x.code_postal) }));
}
export function place(id) {
  if (!postalReady() || !id) return null;
  const x = db.prepare(`${PLACE} WHERE q.id = ?`).get(Number(id));
  return x ? { ...x, code_postal: String(x.code_postal) } : null;
}
