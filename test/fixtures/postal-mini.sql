-- PETIT extrait pour les tests, au même format que fenix-postal-codes-rdc-seed.sql (ocpt.cd).
-- Ce ne sont PAS les vraies données complètes : seulement les lignes citées dans le brief.
DROP TABLE IF EXISTS postal_quartiers;
DROP TABLE IF EXISTS postal_villes;
DROP TABLE IF EXISTS postal_provinces;
DROP TABLE IF EXISTS postal_communes;
CREATE TABLE postal_provinces (code TEXT PRIMARY KEY, nom TEXT NOT NULL);
CREATE TABLE postal_villes (id INTEGER PRIMARY KEY, province_code TEXT NOT NULL REFERENCES postal_provinces(code), nom TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('ville','territoire')), UNIQUE (province_code, nom));
CREATE TABLE postal_quartiers (id INTEGER PRIMARY KEY, province_code TEXT NOT NULL REFERENCES postal_provinces(code), ville_id INTEGER NOT NULL REFERENCES postal_villes(id), commune TEXT NOT NULL, nom TEXT NOT NULL, code_postal TEXT NOT NULL, bureau TEXT, UNIQUE (ville_id, commune, nom, code_postal));
INSERT OR IGNORE INTO postal_provinces (code, nom) VALUES ('10', 'Kinshasa'), ('71', 'Haut-Katanga'), ('45', 'Tshuapa'), ('32', 'Kwilu'), ('73', 'Haut-Lomami');
INSERT OR IGNORE INTO postal_villes (id, province_code, nom, kind) VALUES
  (1, '10', 'Kinshasa', 'ville'), (2, '71', 'Lubumbashi', 'ville'), (3, '71', 'Likasi', 'ville'),
  (4, '45', 'Ikela', 'territoire'), (5, '45', 'Monkoto', 'territoire'), (6, '32', 'Gungu', 'territoire'), (7, '73', 'Kamina', 'ville');
INSERT OR IGNORE INTO postal_quartiers (id, province_code, ville_id, commune, nom, code_postal, bureau) VALUES
  (1, '10', 1, 'SELEMBAO', 'CITE-VERTE', '1016020', 'SELEMBAO'),
  (2, '10', 1, 'SELEMBAO', 'MOLENDE', '1016030', 'SELEMBAO'),
  (3, '10', 1, 'BANDALUNGWA', 'ADOULA', '1018011', 'BANDALUNGWA'),
  (4, '10', 1, 'GOMBE', 'LEMERA', '1003101', 'GOMBE'),
  (5, '10', 1, 'KALAMU', 'MATONGE II', '1022091', 'KALAMU'),
  (6, '71', 2, 'ANNEXE', 'KALEBUKA', '7110100', NULL),
  (7, '45', 4, 'TSHUAPA', 'TSHUAPA', '4505050', NULL),
  (8, '45', 5, 'TSHUAPA', 'TSHUAPA', '4505050', NULL),
  (9, '32', 6, 'GUNGU', 'GUNGU', '3203011', NULL),
  (10, '32', 6, 'GUNGU', 'GUNGU', '3203020', NULL),
  (11, '32', 6, 'GUNGU', 'KILEMBE', '3203030', NULL),
  (12, '73', 7, 'KAMINA', '14', '7301014', NULL),
  (13, '10', 1, 'LINGAWALA', 'LUMUMBA', '1005010', NULL),
  (14, '10', 1, 'KINSENSO', 'AMBA', '1011020', NULL);
