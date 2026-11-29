// Base de données SQLite : un seul fichier, facile à sauvegarder.
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

const DATA_DIR = process.env.DATA_DIR || path.resolve('data');
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(path.join(DATA_DIR, 'photos'), { recursive: true });
fs.mkdirSync(path.join(DATA_DIR, 'product-photos'), { recursive: true });
fs.mkdirSync(path.join(DATA_DIR, 'payment-proofs'), { recursive: true }); // preuves Mobile Money : internes, jamais publiques // photos des articles : visibles seulement par le personnel

export const dataDir = DATA_DIR;
export const db = new Database(process.env.DB_FILE || path.join(DATA_DIR, 'kincolis.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS agencies (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'agence',          -- agence | relais | franchise
  commune TEXT, address TEXT, lat REAL, lng REAL,
  commission_pct REAL NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS merchants (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL, contact_name TEXT, phone TEXT NOT NULL,
  kind TEXT, volume TEXT,
  commune TEXT, landmark TEXT, lat REAL, lng REAL,
  payout_operator TEXT, payout_number TEXT,
  status TEXT NOT NULL DEFAULT 'en_attente',      -- en_attente | actif | suspendu
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  role TEXT NOT NULL,                              -- admin | agent | livreur | commercant
  name TEXT NOT NULL,
  phone TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  agency_id INTEGER REFERENCES agencies(id),
  merchant_id INTEGER REFERENCES merchants(id),
  zone TEXT,                                       -- secteur habituel du livreur
  last_lat REAL, last_lng REAL, last_seen TEXT,    -- dernière position connue du livreur
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS communes (
  name TEXT PRIMARY KEY,
  secteur TEXT NOT NULL                            -- communes voisines = même secteur
);

CREATE TABLE IF NOT EXISTS rates (
  zone INTEGER NOT NULL,                           -- 1 même commune, 2 même secteur, 3 autre
  size TEXT NOT NULL,                              -- petit | moyen | grand
  price_fc INTEGER NOT NULL,
  PRIMARY KEY (zone, size)
);

CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS shipments (
  id INTEGER PRIMARY KEY,
  tracking TEXT NOT NULL UNIQUE,
  merchant_id INTEGER REFERENCES merchants(id),
  agency_id INTEGER REFERENCES agencies(id),       -- agence où le colis a été déposé
  pickup_agency_id INTEGER REFERENCES agencies(id),-- si le client vient chercher en agence
  sender_name TEXT NOT NULL, sender_phone TEXT NOT NULL,
  from_commune TEXT, from_landmark TEXT, from_lat REAL, from_lng REAL,
  recipient_name TEXT NOT NULL, recipient_phone TEXT NOT NULL,
  to_commune TEXT, to_landmark TEXT, to_lat REAL, to_lng REAL,
  size TEXT NOT NULL, weight_kg REAL, description TEXT,
  declared_value_fc INTEGER DEFAULT 0, insured INTEGER DEFAULT 0, express INTEGER DEFAULT 0,
  zone INTEGER, price_fc INTEGER NOT NULL,
  pay_method TEXT NOT NULL,                        -- mpesa | orange | airtel | cash | cod | compte
  shipping_paid INTEGER NOT NULL DEFAULT 0,
  cod_amount_fc INTEGER NOT NULL DEFAULT 0,        -- prix de la marchandise, payé d'avance par le client, reversé au commerçant
  status TEXT NOT NULL DEFAULT 'cree',
  driver_id INTEGER REFERENCES users(id),
  shelf TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  otp_hash TEXT,
  photo TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  delivered_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_ship_status ON shipments(status);
CREATE INDEX IF NOT EXISTS idx_ship_driver ON shipments(driver_id);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  shipment_id INTEGER NOT NULL REFERENCES shipments(id),
  status TEXT NOT NULL, note TEXT,
  user_id INTEGER REFERENCES users(id),
  lat REAL, lng REAL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Argent encaissé par un livreur ou une agence, en attente de remise
CREATE TABLE IF NOT EXISTS cash (
  id INTEGER PRIMARY KEY,
  holder_type TEXT NOT NULL,                       -- livreur | agence
  holder_id INTEGER NOT NULL,
  shipment_id INTEGER REFERENCES shipments(id),
  sale_id INTEGER,
  kind TEXT NOT NULL,                              -- port | marchandise | vente
  method TEXT NOT NULL,                            -- cash | mpesa | orange | airtel
  amount_fc INTEGER NOT NULL,
  closing_id INTEGER REFERENCES closings(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS closings (
  id INTEGER PRIMARY KEY,
  holder_type TEXT NOT NULL, holder_id INTEGER NOT NULL,
  day TEXT NOT NULL,
  expected_cash_fc INTEGER NOT NULL, given_cash_fc INTEGER NOT NULL,
  mobile_fc INTEGER NOT NULL, gap_fc INTEGER NOT NULL,
  note TEXT, validated_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Ce qu'on doit au commerçant : marchandise payée d'avance par le client (pas un revenu de Fenix)
CREATE TABLE IF NOT EXISTS payouts (
  id INTEGER PRIMARY KEY,
  merchant_id INTEGER NOT NULL REFERENCES merchants(id),
  amount_fc INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'a_reverser',       -- a_reverser | reverse
  reference TEXT,
  shipment_ids TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at TEXT
);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL, category TEXT NOT NULL,
  price_fc INTEGER NOT NULL,
  is_service INTEGER NOT NULL DEFAULT 0,           -- un service n'a pas de stock
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS stock (
  agency_id INTEGER NOT NULL REFERENCES agencies(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  qty INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (agency_id, product_id)
);

CREATE TABLE IF NOT EXISTS sales (
  id INTEGER PRIMARY KEY,
  agency_id INTEGER NOT NULL REFERENCES agencies(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  total_fc INTEGER NOT NULL, pay_method TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sale_items (
  sale_id INTEGER NOT NULL REFERENCES sales(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  qty INTEGER NOT NULL, unit_price_fc INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS mailboxes (
  id INTEGER PRIMARY KEY,
  agency_id INTEGER NOT NULL REFERENCES agencies(id),
  number TEXT NOT NULL,
  holder_name TEXT NOT NULL, holder_phone TEXT NOT NULL,
  expires_on TEXT NOT NULL,
  UNIQUE (agency_id, number)
);

CREATE TABLE IF NOT EXISTS sms_log (
  id INTEGER PRIMARY KEY, phone TEXT NOT NULL, message TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

CREATE_NOTIF();

function addColumn(table, col, def) {
  if (![table, col].every((x) => /^[A-Za-z0-9_]+$/.test(x))) throw new Error(`Nom de colonne invalide : ${table}.${col}`);
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}
function CREATE_NOTIF() {
  db.exec(`CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY, channel TEXT NOT NULL CHECK (channel IN ('sms','email')),
    to_addr TEXT NOT NULL, subject TEXT, message TEXT NOT NULL,
    shipment_id INTEGER, merchant_id INTEGER, audience TEXT,
    status TEXT NOT NULL DEFAULT 'enregistre', error TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_notif_merchant ON notifications(merchant_id, id);`);
}
// Type de chauffeur : salarie (payé au salaire) | independant (sa moto, son essence). Chacun a son taux de part.
addColumn('users', 'driver_kind', "TEXT NOT NULL DEFAULT 'salarie'");
addColumn('communes', 'lat', 'REAL');
addColumn('communes', 'lng', 'REAL');
addColumn('merchants', 'email', 'TEXT');
addColumn('merchants', 'notify_sms', 'INTEGER NOT NULL DEFAULT 1');
addColumn('merchants', 'notify_email', 'INTEGER NOT NULL DEFAULT 1');
addColumn('shipments', 'recipient_email', 'TEXT');
// Paiement avant le départ du colis : paye | en_attente | compte (facture hebdomadaire du commerçant).
addColumn('shipments', 'payment_status', 'TEXT');
// Code de livraison : sel, date de création, essais ratés et blocage temporaire.
addColumn('shipments', 'otp_salt', 'TEXT');
addColumn('shipments', 'otp_created_at', 'TEXT');
addColumn('shipments', 'otp_attempts', 'INTEGER NOT NULL DEFAULT 0');
addColumn('shipments', 'otp_locked_until', 'TEXT');
addColumn('shipments', 'payment_ref', 'TEXT');
addColumn('shipments', 'paid_at', 'TEXT');
// Un commerçant ne peut se connecter qu'une fois validé (comptes créés avant cette règle compris).
db.exec(`UPDATE users SET active = 0 WHERE role = 'commercant' AND active = 1
  AND merchant_id IN (SELECT id FROM merchants WHERE status != 'actif')`);
// Anciens réglages du prix par zone et du supplément dynamique : retirés.
db.exec(`DELETE FROM settings WHERE key IN ('pricing_mode','km_fc','surge_on','busy_score','very_busy_score','busy_pct',
  'very_busy_pct','traffic_hours','traffic_pct','surge_max_pct','cod_fee_pct','driver_share_pct')`);
addColumn('shipments', 'sender_email', 'TEXT');
// Nom, post-nom et prénom séparés (réservation en ligne). sender_name / recipient_name gardent le nom complet.
for (const who of ['sender', 'recipient']) for (const part of ['nom', 'postnom', 'prenom']) addColumn('shipments', `${who}_${part}`, 'TEXT');
// Adresse postale du destinataire (codes postaux de la RDC, ocpt.cd). Les anciens colis n'en ont pas : rien ne change pour eux.
for (const c of ['to_postal_code', 'to_quartier', 'to_postal_commune', 'to_ville', 'to_province']) addColumn('shipments', c, 'TEXT');

export const setting = (key, fallback = null) => {
  const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return r ? r.value : fallback;
};
export const tx = (fn) => db.transaction(fn);

// ----- Caisse au comptoir (POS) -----
// Produit : code-barres (unique), prix d'achat, photo (jamais publiée en ligne), seuil d'alerte, description.
addColumn('products', 'barcode', 'TEXT');
addColumn('products', 'purchase_price_fc', 'INTEGER DEFAULT 0');
addColumn('products', 'photo_url', 'TEXT');
addColumn('products', 'min_stock', 'INTEGER NOT NULL DEFAULT 5');
addColumn('products', 'description', 'TEXT');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode) WHERE barcode IS NOT NULL');
// Vente : remise, montant reçu, monnaie rendue ; coût d'achat figé au moment de la vente (bénéfice exact).
addColumn('sales', 'discount_fc', 'INTEGER NOT NULL DEFAULT 0');
addColumn('sales', 'amount_received_fc', 'INTEGER');
addColumn('sales', 'change_fc', 'INTEGER NOT NULL DEFAULT 0');
addColumn('sale_items', 'unit_cost_fc', 'INTEGER NOT NULL DEFAULT 0');
// Remise en % décidée par le vendeur sur chaque ligne ; sales.discount_fc = somme des remises des lignes.
addColumn('sale_items', 'discount_pct', 'REAL NOT NULL DEFAULT 0');
addColumn('sale_items', 'discount_fc', 'INTEGER NOT NULL DEFAULT 0');
// Règle de l'entreprise : chaque paiement Mobile Money est prouvé par la photo de la notification (fichier interne).
addColumn('sales', 'payment_ref', 'TEXT');
addColumn('sales', 'payment_proof', 'TEXT');
addColumn('sales', 'payer_phone', 'TEXT');
// Paiement en dollars au comptoir : taux du jour tapé à la caisse, monnaie rendue en FC.
addColumn('sales', 'currency', "TEXT NOT NULL DEFAULT 'FC'");   // FC | USD
addColumn('sales', 'received_usd', 'REAL');                     // dollars apportés par le client
addColumn('sales', 'rate_fc', 'INTEGER');                       // taux utilisé : 1 $ = rate_fc FC
addColumn('cash', 'amount_usd', 'REAL');                        // dollars entrés dans la caisse
addColumn('closings', 'usd_received', 'REAL NOT NULL DEFAULT 0');
// Pas de double vente : une clé par encaissement, envoyée par la caisse ; un 2e envoi rend la même vente.
addColumn('sales', 'client_key', 'TEXT');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_sales_client_key ON sales(agency_id, client_key) WHERE client_key IS NOT NULL'); // téléphone du client qui a envoyé l'argent (lu sur la notification)
db.exec('CREATE INDEX IF NOT EXISTS idx_sales_day ON sales(created_at)');

// ----- Rôle manager (gérant d'agence) et remise réglée sur le produit -----
addColumn('products', 'discount_pct', 'REAL NOT NULL DEFAULT 0');
// Article propre à une agence (créé par son manager). NULL = catalogue commun, géré par le propriétaire.
addColumn('products', 'agency_id', 'INTEGER REFERENCES agencies(id)'); // remise automatique à la caisse (0 = aucune)

// ----- Journal d'activité : ajout seulement, jamais modifié ni effacé -----
db.exec(`
CREATE TABLE IF NOT EXISTS journal (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  user_id INTEGER, user_name TEXT, user_role TEXT, agency_id INTEGER,
  action TEXT NOT NULL,
  product_id INTEGER, product_name TEXT,
  entity TEXT, entity_id INTEGER,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_journal_at ON journal(at);
CREATE INDEX IF NOT EXISTS idx_journal_action ON journal(action);
CREATE INDEX IF NOT EXISTS idx_journal_user ON journal(user_id);
CREATE INDEX IF NOT EXISTS idx_journal_product ON journal(product_id);
CREATE TRIGGER IF NOT EXISTS journal_no_update BEFORE UPDATE ON journal BEGIN SELECT RAISE(ABORT, 'Journal : modification interdite'); END;
CREATE TRIGGER IF NOT EXISTS journal_no_delete BEFORE DELETE ON journal BEGIN SELECT RAISE(ABORT, 'Journal : suppression interdite'); END;
`);
// ----- Prix et remise PAR AGENCE (pas de ligne = prix de base du produit) -----
db.exec(`CREATE TABLE IF NOT EXISTS agency_prices (
  agency_id INTEGER NOT NULL REFERENCES agencies(id), product_id INTEGER NOT NULL REFERENCES products(id),
  price_fc INTEGER NOT NULL, discount_pct REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_by INTEGER,
  PRIMARY KEY (agency_id, product_id));
CREATE TABLE IF NOT EXISTS price_alerts (id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL, agency_id INTEGER NOT NULL,
  message TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, resolved_at TEXT);
CREATE INDEX IF NOT EXISTS idx_price_alerts_open ON price_alerts(product_id, agency_id) WHERE resolved_at IS NULL;
-- Messages entre le propriétaire et chaque manager (une conversation par manager)
CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, manager_id INTEGER NOT NULL REFERENCES users(id),
  from_user_id INTEGER, from_role TEXT NOT NULL, from_name TEXT, body TEXT NOT NULL, auto INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, read_at TEXT);
CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(manager_id, id);`);
// ----- Coordonnées complètes de l'agence (adresse déjà présente) -----
addColumn('agencies', 'email', 'TEXT');
addColumn('agencies', 'phone', 'TEXT');
