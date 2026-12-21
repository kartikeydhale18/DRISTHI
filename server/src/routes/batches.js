import crypto from 'node:crypto';
import { Router } from 'express';
import QRCode from 'qrcode';
import { pool } from '../../db/pool.js';
import { requireRole } from '../middleware/auth.js';
import {
  decryptPrivateKey,
  encryptPrivateKey,
  generateEd25519KeyPair,
  loadKeyCache,
  signUnitToken,
} from '../crypto/ed25519.js';

const router = Router();

/**
 * GET /api/batches
 * List all batches with unit counts and manufacturer info.
 */
router.get(
  '/batches',
  requireRole('admin', 'manufacturer'),
  async (req, res) => {
    try {
      const mfgFilter = req.user?.manufacturer_id ? 'WHERE b.manufacturer_id = $1' : '';
      const params = req.user?.manufacturer_id ? [req.user.manufacturer_id] : [];

      const { rows } = await pool.query(
        `SELECT b.*, m.name AS manufacturer_name, m.audit_status, m.nabl_status,
          COUNT(q.unit_id)::int AS total_units,
          COUNT(q.unit_id) FILTER (WHERE q.status = 'GENERATED')::int AS generated_units,
          COUNT(q.unit_id) FILTER (WHERE q.status = 'ACTIVE')::int AS active_units,
          COUNT(q.unit_id) FILTER (WHERE q.status = 'CLAIMED')::int AS claimed_units,
          COUNT(q.unit_id) FILTER (WHERE q.status = 'FLAGGED_CLONE')::int AS flagged_units
        FROM batches b
        JOIN manufacturers m ON m.id = b.manufacturer_id
        LEFT JOIN qr_units q ON q.batch_id = b.id
        ${mfgFilter}
        GROUP BY b.id, m.name, m.audit_status, m.nabl_status
        ORDER BY b.created_at DESC`,
        params
      );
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
router.post('/batches', requireRole('manufacturer'), async (req, res) => {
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

    const effectiveMfgId = req.user?.manufacturer_id || manufacturer_id;
    if (!effectiveMfgId || !product_name || !locked_mrp || !mfg_date || !expiry_date) {
      return res.status(400).json({
        status: 'error',
        code: 'INVALID_PAYLOAD',
        message: 'manufacturer_id, product_name, locked_mrp, mfg_date, and expiry_date are required.',
      });
    }

    // 2. Enforce Compliance Gates
    const { rows: mfgRows } = await pool.query(
      'SELECT * FROM manufacturers WHERE id = $1',
      [effectiveMfgId]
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

    // 3. Get or create ACTIVE signing key for manufacturer (encrypted at rest; never exposed to client)
    let { rows: keyRows } = await pool.query(
      `SELECT kid, private_key_pem FROM signing_keys
       WHERE manufacturer_id = $1 AND status = 'ACTIVE' AND valid_to > NOW()
       LIMIT 1`,
      [effectiveMfgId]
    );
    if (keyRows.length === 0) {
      const kp = generateEd25519KeyPair();
      await pool.query(
        `INSERT INTO signing_keys (kid, manufacturer_id, public_key_pem, private_key_pem, status, valid_to)
         VALUES ($1, $2, $3, $4, 'ACTIVE', NOW() + INTERVAL '365 days')`,
        [kp.kid, effectiveMfgId, kp.publicKeyPem, encryptPrivateKey(kp.privateKeyPem)]
      );
      await loadKeyCache(pool);
      keyRows = [{ kid: kp.kid, private_key_pem: kp.privateKeyPem }];
    }
    const kid = keyRows[0].kid;
    const privateKeyPem = decryptPrivateKey(keyRows[0].private_key_pem);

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
        effectiveMfgId,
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

    // 5. Bulk-insert units using UNNEST (DUAL_QR mints 2 QRs per unit: 1 MODE_1 Inner + 1 MODE_2 Outer)
    const unitIds = [];
    const unitModes = [];
    const unitLabels = [];

    for (let i = 0; i < qty; i++) {
      if (verification_mode === 'DUAL_QR') {
        unitIds.push(crypto.randomUUID(), crypto.randomUUID());
        unitModes.push('MODE_1', 'MODE_2');
        unitLabels.push(`UNIT_${i + 1}_INNER`, `UNIT_${i + 1}_OUTER`);
      } else {
        unitIds.push(crypto.randomUUID());
        unitModes.push(verification_mode);
        unitLabels.push(verification_mode === 'MODE_1' ? `UNIT_${i + 1}_INNER` : `UNIT_${i + 1}_OUTER`);
      }
    }

    const CHUNK = 10000;
    for (let i = 0; i < unitIds.length; i += CHUNK) {
      const idSlice = unitIds.slice(i, i + CHUNK);
      const modeSlice = unitModes.slice(i, i + CHUNK);
      const labelSlice = unitLabels.slice(i, i + CHUNK);
      await pool.query(
        `INSERT INTO qr_units (unit_id, batch_id, kid, status, unit_mode, unit_label)
         SELECT u, $1::uuid, $2, $3, m, l
         FROM UNNEST($4::uuid[], $5::varchar[], $6::varchar[]) AS t(u, m, l)`,
        [batchId, kid, initialStatus, idSlice, modeSlice, labelSlice]
      );
    }

    const sampleToken = signUnitToken(
      { uid: unitIds[0], bid: batchId, mode: unitModes[0] },
      kid,
      privateKeyPem
    );

    const responseBody = {
      status: 'success',
      batch_id: batchId,
      generated_units: qty,
      generated_qr_codes: unitIds.length,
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
router.post('/batches/:id/dispatch', requireRole('manufacturer'), async (req, res) => {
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
router.get('/batches/:id/export', requireRole('manufacturer'), async (req, res) => {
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
      `SELECT q.unit_id, q.kid, q.status, q.unit_mode, q.unit_label, sk.private_key_pem
       FROM qr_units q
       JOIN signing_keys sk ON sk.kid = q.kid
       WHERE q.batch_id = $1
       ORDER BY q.unit_label ASC, q.unit_id ASC
       LIMIT $2`,
      [id, limit]
    );

    const origin = `${req.protocol}://${req.get('host')}`;
    const tokens = await Promise.all(
      units.map(async (u) => {
        const effectiveMode = u.unit_mode || batch.verification_mode;
        const token = signUnitToken(
          { uid: u.unit_id, bid: batch.id, mode: effectiveMode },
          u.kid,
          decryptPrivateKey(u.private_key_pem)
        );
        const verifyUrl = `${origin}/v/${token}`;
        return {
          unit_id: u.unit_id,
          status: u.status,
          unit_mode: effectiveMode,
          unit_label: u.unit_label,
          kid: u.kid,
          token,
          verify_url: verifyUrl,
          qr_data_url: includeQr ? await QRCode.toDataURL(verifyUrl, { width: 420, margin: 4 }) : undefined,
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
