import crypto from 'node:crypto';
import { Router } from 'express';
import QRCode from 'qrcode';
import { pool } from '../../db/pool.js';
import { requireRole } from '../middleware/auth.js';
import { generateEd25519KeyPair, loadKeyCache, signUnitToken } from '../crypto/ed25519.js';

const router = Router();

/**
 * GET /api/batches
 * List all batches with unit counts and manufacturer info.
 */
router.get(
  '/batches',
  requireRole('admin', 'manufacturer', 'lab'),
  async (_req, res) => {
    try {
      const { rows } = await pool.query(`
        SELECT b.*, m.name AS manufacturer_name, m.audit_status, m.nabl_status,
          COUNT(q.unit_id)::int AS total_units,
          COUNT(q.unit_id) FILTER (WHERE q.status = 'CLAIMED')::int AS claimed_units,
          COUNT(q.unit_id) FILTER (WHERE q.status = 'FLAGGED_CLONE')::int AS flagged_units
        FROM batches b
        JOIN manufacturers m ON m.id = b.manufacturer_id
        LEFT JOIN qr_units q ON q.batch_id = b.id
        GROUP BY b.id, m.name, m.audit_status, m.nabl_status
        ORDER BY b.created_at DESC
      `);
      res.json({ status: 'success', batches: rows });
    } catch (err) {
      res.status(500).json({ status: 'error', message: err.message });
    }
  }
);

/**
 * POST /api/batches [Role: manufacturer]
 * Headers: Idempotency-Key: <uuid>, X-API-Key: <key>
 * Enforces compliance gates & monthly_unit_cap, then bulk-inserts units via UNNEST.
 */
router.post('/batches', requireRole('manufacturer', 'admin'), async (req, res) => {
  const idempotencyKey = req.headers['idempotency-key'];
  if (!idempotencyKey) {
    return res.status(400).json({
      status: 'error',
      code: 'MISSING_IDEMPOTENCY_KEY',
      message: 'Idempotency-Key header is required.',
    });
  }

  try {
    // 1. Check idempotency cache
    const { rows: idemRows } = await pool.query(
      'SELECT response_status, response_body FROM idempotency_keys WHERE key = $1',
      [idempotencyKey]
    );
    if (idemRows.length > 0) {
      return res.status(idemRows[0].response_status).json(idemRows[0].response_body);
    }

    const {
      manufacturer_id,
      product_name,
      locked_mrp,
      mfg_date,
      expiry_date,
      verification_mode = 'MODE_1',
      reference_image_url = 'https://images.unsplash.com/photo-1631452180519-c014fe946bc7?w=400&q=80',
      unit_quantity = 100,
      auto_activate = true,
      last_lab_test_date,
      last_lab_test_scope = 'Facility Assay: Purity & Contaminant Screen',
    } = req.body || {};

    if (!manufacturer_id || !product_name || !locked_mrp || !mfg_date || !expiry_date) {
      return res.status(400).json({
        status: 'error',
        code: 'INVALID_PAYLOAD',
        message: 'manufacturer_id, product_name, locked_mrp, mfg_date, and expiry_date are required.',
      });
    }

    // 2. Enforce Compliance Gates
    const { rows: mfgRows } = await pool.query(
      'SELECT * FROM manufacturers WHERE id = $1',
      [manufacturer_id]
    );
    if (mfgRows.length === 0) {
      return res.status(404).json({ status: 'error', message: 'Manufacturer not found' });
    }
    const mfg = mfgRows[0];

    const failures = [];
    if (mfg.audit_status !== 'COMPLIANT') {
      failures.push(`audit_status is '${mfg.audit_status}' (must be 'COMPLIANT')`);
    }
    if (new Date(mfg.audit_expiry_date).getTime() <= Date.now()) {
      failures.push(`audit_expiry_date (${mfg.audit_expiry_date}) has expired`);
    }
    if (mfg.nabl_status !== 'APPROVED') {
      failures.push(`nabl_status is '${mfg.nabl_status}' (must be 'APPROVED')`);
    }
    const qty = Number(unit_quantity);
    if (!Number.isInteger(qty) || qty < 1 || qty > mfg.monthly_unit_cap) {
      failures.push(
        `unit_quantity (${qty}) exceeds licensed monthly_unit_cap (${mfg.monthly_unit_cap})`
      );
    }

    if (failures.length > 0) {
      return res.status(403).json({
        status: 'error',
        code: 'COMPLIANCE_GATE_BLOCKED',
        message: 'Batch issuance blocked by regulatory compliance gate.',
        reasons: failures,
      });
    }

    // 3. Get or create ACTIVE signing key for manufacturer
    let { rows: keyRows } = await pool.query(
      `SELECT kid, private_key_pem FROM signing_keys
       WHERE manufacturer_id = $1 AND status = 'ACTIVE' AND valid_to > NOW()
       LIMIT 1`,
      [manufacturer_id]
    );
    if (keyRows.length === 0) {
      const kp = generateEd25519KeyPair();
      await pool.query(
        `INSERT INTO signing_keys (kid, manufacturer_id, public_key_pem, private_key_pem, status, valid_to)
         VALUES ($1, $2, $3, $4, 'ACTIVE', NOW() + INTERVAL '365 days')`,
        [kp.kid, manufacturer_id, kp.publicKeyPem, kp.privateKeyPem]
      );
      await loadKeyCache(pool);
      keyRows = [{ kid: kp.kid, private_key_pem: kp.privateKeyPem }];
    }
    const { kid, private_key_pem: privateKeyPem } = keyRows[0];

    // 4. Create batch
    const initialStatus = auto_activate ? 'ACTIVE' : 'GENERATED';
    const { rows: batchRows } = await pool.query(
      `INSERT INTO batches (
         manufacturer_id, product_name, locked_mrp, mfg_date, expiry_date,
         verification_mode, reference_image_url, coa_status, coa_url,
         last_lab_test_date, last_lab_test_scope, dispatched_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'VERIFIED', $8, $9, $10, $11)
       RETURNING id`,
      [
        manufacturer_id,
        product_name,
        locked_mrp,
        mfg_date,
        expiry_date,
        verification_mode,
        reference_image_url,
        `https://mock-lab-portal.example/coa/verify/${Math.floor(100000 + Math.random() * 900000)}`,
        last_lab_test_date || new Date().toISOString().slice(0, 10),
        last_lab_test_scope,
        auto_activate ? new Date() : null,
      ]
    );
    const batchId = batchRows[0].id;

    // 5. Bulk-insert units using UNNEST (chunked at 10,000 to stay well below PG limits)
    const unitIds = Array.from({ length: qty }, () => crypto.randomUUID());
    const CHUNK = 10000;
    for (let i = 0; i < unitIds.length; i += CHUNK) {
      const slice = unitIds.slice(i, i + CHUNK);
      await pool.query(
        `INSERT INTO qr_units (unit_id, batch_id, kid, status)
         SELECT u, $1::uuid, $2, $3 FROM UNNEST($4::uuid[]) AS u`,
        [batchId, kid, initialStatus, slice]
      );
    }

    const sampleToken = signUnitToken(
      { uid: unitIds[0], bid: batchId, mode: verification_mode },
      kid,
      privateKeyPem
    );

    const responseBody = {
      status: 'success',
      batch_id: batchId,
      generated_units: qty,
      initial_unit_status: initialStatus,
      key_id: kid,
      sample_token: sampleToken,
    };

    await pool.query(
      `INSERT INTO idempotency_keys (key, response_status, response_body)
       VALUES ($1, 201, $2) ON CONFLICT (key) DO NOTHING`,
      [idempotencyKey, JSON.stringify(responseBody)]
    );

    res.status(201).json(responseBody);
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

/**
 * POST /api/batches/:id/dispatch [Role: manufacturer]
 * Transitions GENERATED units to ACTIVE and records dispatched_at.
 */
router.post('/batches/:id/dispatch', requireRole('manufacturer', 'admin'), async (req, res) => {
  const { id } = req.params;
  try {
    const { rows } = await pool.query(
      `UPDATE batches SET dispatched_at = COALESCE(dispatched_at, NOW()) WHERE id = $1 RETURNING id, dispatched_at`,
      [id]
    );
    if (rows.length === 0) {
      return res.status(404).json({ status: 'error', message: 'Batch not found' });
    }
    const updated = await pool.query(
      `UPDATE qr_units SET status = 'ACTIVE' WHERE batch_id = $1 AND status = 'GENERATED'`,
      [id]
    );
    res.json({
      status: 'success',
      batch_id: id,
      dispatched_at: rows[0].dispatched_at,
      activated_units: updated.rowCount,
    });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

/**
 * GET /api/batches/:id/export [Role: manufacturer]
 * Returns pre-signed JWS tokens (+ optional QR data URL for first N units) for factory printers.
 */
router.get('/batches/:id/export', requireRole('manufacturer', 'admin'), async (req, res) => {
  const { id } = req.params;
  const limit = Math.min(Number(req.query.limit) || 20, 500);
  const includeQr = req.query.qr === 'true';

  try {
    const { rows: batchRows } = await pool.query(
      `SELECT id, product_name, verification_mode FROM batches WHERE id = $1`,
      [id]
    );
    if (batchRows.length === 0) {
      return res.status(404).json({ status: 'error', message: 'Batch not found' });
    }
    const batch = batchRows[0];

    const { rows: units } = await pool.query(
      `SELECT q.unit_id, q.kid, q.status, sk.private_key_pem
       FROM qr_units q
       JOIN signing_keys sk ON sk.kid = q.kid
       WHERE q.batch_id = $1
       LIMIT $2`,
      [id, limit]
    );

    const origin = `${req.protocol}://${req.get('host')}`;
    const tokens = await Promise.all(
      units.map(async (u) => {
        const token = signUnitToken(
          { uid: u.unit_id, bid: batch.id, mode: batch.verification_mode },
          u.kid,
          u.private_key_pem
        );
        const verifyUrl = `${origin}/v/${token}`;
        return {
          unit_id: u.unit_id,
          status: u.status,
          kid: u.kid,
          token,
          verify_url: verifyUrl,
          qr_data_url: includeQr ? await QRCode.toDataURL(verifyUrl, { width: 220, margin: 1 }) : undefined,
        };
      })
    );

    res.json({
      status: 'success',
      batch_id: batch.id,
      product_name: batch.product_name,
      verification_mode: batch.verification_mode,
      count: tokens.length,
      units: tokens,
    });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

export default router;
