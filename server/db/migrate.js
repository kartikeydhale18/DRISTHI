import fs from 'fs';
import path from 'path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'url';
import { pool } from './pool.js';
import { generateEd25519KeyPair } from '../src/crypto/ed25519.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export async function runMigrationsAndSeed() {
  const schemaSql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  await pool.query(schemaSql);
  console.log('[DB] Schema applied.');

  const { rows: existing } = await pool.query('SELECT COUNT(*)::int AS cnt FROM manufacturers');
  if (existing[0].cnt > 0) {
    console.log('[DB] Seed data already present, skipping seed.');
    return;
  }

  const compliantMfgId = '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d';
  const suspendedMfgId = '109156be-c4fb-41ea-b1b4-efe1671c5836';

  // 1. Seed 1 COMPLIANT + 1 SUSPENDED manufacturer
  await pool.query(
    `INSERT INTO manufacturers (id, name, audit_status, audit_expiry_date, nabl_status, monthly_unit_cap)
     VALUES
       ($1, 'Sahyadri Pure Foods Pvt. Ltd.', 'COMPLIANT', NOW() + INTERVAL '180 days', 'APPROVED', 100000),
       ($2, 'Deccan Agro Extracts Ltd.', 'SUSPENDED', NOW() - INTERVAL '10 days', 'REJECTED', 50000)`,
    [compliantMfgId, suspendedMfgId]
  );

  // 2. Seed regulatory licenses
  await pool.query(
    `INSERT INTO manufacturer_licenses (manufacturer_id, license_type, license_number)
     VALUES
       ($1, 'FSSAI', '10019022009876'),
       ($1, 'BIS', 'CM/L-8765432'),
       ($2, 'FSSAI', '10019022001122')`,
    [compliantMfgId, suspendedMfgId]
  );

  // 3. Seed Ed25519 signing key for compliant manufacturer
  const keyPair = generateEd25519KeyPair();
  await pool.query(
    `INSERT INTO signing_keys (kid, manufacturer_id, public_key_pem, private_key_pem, status, valid_to)
     VALUES ($1, $2, $3, $4, 'ACTIVE', NOW() + INTERVAL '365 days')`,
    [keyPair.kid, compliantMfgId, keyPair.publicKeyPem, keyPair.privateKeyPem]
  );

  // 4. Seed 2 demo batches (1 Mode 1, 1 Mode 2) with 5 units each
  const mode1BatchId = 'c4a7c06e-8260-449e-b8d7-7f8a798f4848';
  const mode2BatchId = 'e2d5a841-5521-41e8-9f1a-4b2d8a1c9012';

  await pool.query(
    `INSERT INTO batches (
       id, manufacturer_id, product_name, locked_mrp, mfg_date, expiry_date,
       verification_mode, reference_image_url, coa_status, coa_url,
       last_lab_test_date, last_lab_test_scope, dispatched_at, is_recalled
     ) VALUES
       (
         $1, $3, 'Ultra-Pure A2 Desi Cow Ghee 500ml', 750.00, CURRENT_DATE, CURRENT_DATE + INTERVAL '180 days',
         'MODE_1', 'https://images.unsplash.com/photo-1631452180519-c014fe946bc7?w=400&q=80',
         'VERIFIED', 'https://mock-lab-portal.example/coa/verify/987123',
         CURRENT_DATE - INTERVAL '15 days', 'Facility Assay: Purity & Zero Mineral Oil Adulteration',
         NOW() - INTERVAL '2 days', false
       ),
       (
         $2, $3, 'Kashmiri Lal Mirch Spice Pouch 50g', 35.00, CURRENT_DATE, CURRENT_DATE + INTERVAL '240 days',
         'MODE_2', 'https://images.unsplash.com/photo-1596040033229-a9821ebd058d?w=400&q=80',
         'VERIFIED', 'https://mock-lab-portal.example/coa/verify/987124',
         CURRENT_DATE - INTERVAL '15 days', 'Facility Assay: Sudan Dye Negative & Moisture < 8%',
         NOW() - INTERVAL '1 day', false
       )`,
    [mode1BatchId, mode2BatchId, compliantMfgId]
  );

  // Seed 5 Mode 1 units (first one with deterministic UUID for easy demo/testing)
  const mode1Units = [
    'fa42e8bb-2d73-421a-9566-14f4cf8bab8a',
    crypto.randomUUID(),
    crypto.randomUUID(),
    crypto.randomUUID(),
    crypto.randomUUID(),
  ];
  const mode2Units = [
    'ab12c34d-5678-49ef-9012-3456789abcde',
    crypto.randomUUID(),
    crypto.randomUUID(),
    crypto.randomUUID(),
    crypto.randomUUID(),
  ];

  await pool.query(
    `INSERT INTO qr_units (unit_id, batch_id, kid, status)
     SELECT u, $1::uuid, $2, 'ACTIVE' FROM UNNEST($3::uuid[]) AS u`,
    [mode1BatchId, keyPair.kid, mode1Units]
  );

  await pool.query(
    `INSERT INTO qr_units (unit_id, batch_id, kid, status)
     SELECT u, $1::uuid, $2, 'ACTIVE' FROM UNNEST($3::uuid[]) AS u`,
    [mode2BatchId, keyPair.kid, mode2Units]
  );

  console.log('[DB] Seeded 2 manufacturers, 1 Ed25519 key, 2 batches, and 10 QR units.');
}

// Run directly if executed via `node db/migrate.js`
if (process.argv[1] && process.argv[1].endsWith('migrate.js')) {
  runMigrationsAndSeed()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[DB Migrate Error]', err);
      process.exit(1);
    });
}
