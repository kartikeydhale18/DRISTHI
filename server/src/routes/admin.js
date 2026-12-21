import crypto from 'node:crypto';
import { Router } from 'express';
import { pool } from '../../db/pool.js';
import { requireRole } from '../middleware/auth.js';
import {
  encryptPrivateKey,
  generateEd25519KeyPair,
  hashPassword,
  loadKeyCache,
} from '../crypto/ed25519.js';

const router = Router();

/**
 * GET /api/admin/applications [Role: admin]
 * View factory registration applications.
 */
router.get('/admin/applications', requireRole('admin'), async (_req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT * FROM manufacturer_applications ORDER BY created_at DESC'
    );
    res.json({ status: 'success', applications: rows });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

/**
 * POST /api/admin/applications/:id/approve [Role: admin]
 * Approves a factory application, creates manufacturer + license,
 * auto-generates encrypted Ed25519 keypair (never shown to manufacturer),
 * and generates + hashes a unique manufacturer login ID & password.
 */
router.post('/admin/applications/:id/approve', requireRole('admin'), async (req, res) => {
  const { id } = req.params;
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const { rows: appRows } = await client.query(
      'SELECT * FROM manufacturer_applications WHERE id = $1 FOR UPDATE',
      [id]
    );
    if (appRows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ status: 'error', message: 'Application not found' });
    }
    const app = appRows[0];
    if (app.status !== 'PENDING') {
      await client.query('ROLLBACK');
      return res.status(400).json({ status: 'error', message: `Application already ${app.status}` });
    }

    // 1. Create manufacturer
    const { rows: mfgRows } = await client.query(
      `INSERT INTO manufacturers (name, audit_status, audit_expiry_date, nabl_status, monthly_unit_cap)
       VALUES ($1, 'COMPLIANT', NOW() + INTERVAL '180 days', 'APPROVED', $2)
       RETURNING id`,
      [app.company_name, app.requested_cap]
    );
    const manufacturerId = mfgRows[0].id;

    // 2. Create all submitted regulatory licenses
    const appLicenses =
      Array.isArray(app.licenses) && app.licenses.length > 0
        ? app.licenses
        : app.license_type && app.license_number
        ? [{ license_type: app.license_type, license_number: app.license_number }]
        : [];

    for (const lic of appLicenses) {
      await client.query(
        `INSERT INTO manufacturer_licenses (manufacturer_id, license_type, license_number)
         VALUES ($1, $2, $3)
         ON CONFLICT (license_type, license_number) DO NOTHING`,
        [manufacturerId, lic.license_type, lic.license_number]
      );
    }

    // 3. Auto-generate Ed25519 keypair & encrypt private key at rest
    const kp = generateEd25519KeyPair();
    await client.query(
      `INSERT INTO signing_keys (kid, manufacturer_id, public_key_pem, private_key_pem, status, valid_to)
       VALUES ($1, $2, $3, $4, 'ACTIVE', NOW() + INTERVAL '365 days')`,
      [kp.kid, manufacturerId, kp.publicKeyPem, encryptPrivateKey(kp.privateKeyPem)]
    );

    // 4. Auto-generate Manufacturer Login ID & Password (scrypt hashed)
    const slug = app.company_name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '')
      .slice(0, 10);
    const username = `mfg_${slug}_${crypto.randomBytes(2).toString('hex')}`;
    const generatedPassword = crypto.randomBytes(6).toString('base64url');

    await client.query(
      `INSERT INTO users (username, password_hash, role, manufacturer_id)
       VALUES ($1, $2, 'manufacturer', $3)`,
      [username, hashPassword(generatedPassword), manufacturerId]
    );

    // 5. Mark application APPROVED
    await client.query(
      `UPDATE manufacturer_applications SET status = 'APPROVED' WHERE id = $1`,
      [id]
    );

    await client.query('COMMIT');
    await loadKeyCache(pool);

    res.json({
      status: 'success',
      credentials: {
        manufacturer_id: manufacturerId,
        company_name: app.company_name,
        username,
        password: generatedPassword,
        key_id: kp.kid,
      },
    });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(400).json({ status: 'error', message: err.message });
  } finally {
    client.release();
  }
});

/**
 * POST /api/admin/applications/:id/reject [Role: admin]
 */
router.post('/admin/applications/:id/reject', requireRole('admin'), async (req, res) => {
  const { id } = req.params;
  try {
    const { rows } = await pool.query(
      `UPDATE manufacturer_applications SET status = 'REJECTED' WHERE id = $1 AND status = 'PENDING' RETURNING *`,
      [id]
    );
    if (rows.length === 0) {
      return res.status(404).json({ status: 'error', message: 'Pending application not found' });
    }
    res.json({ status: 'success', application: rows[0] });
  } catch (err) {
    res.status(400).json({ status: 'error', message: err.message });
  }
});

/**
 * GET /api/manufacturers [Role: admin, manufacturer]
 * Manufacturer sees only their own facility; Admin sees all.
 */
router.get(
  '/manufacturers',
  requireRole('admin', 'manufacturer'),
  async (req, res) => {
    try {
      const mfgFilter = req.user?.manufacturer_id ? 'WHERE m.id = $1' : '';
      const params = req.user?.manufacturer_id ? [req.user.manufacturer_id] : [];

      const { rows } = await pool.query(
        `SELECT m.*,
          COALESCE(
            json_agg(DISTINCT jsonb_build_object('license_type', l.license_type, 'license_number', l.license_number))
            FILTER (WHERE l.id IS NOT NULL), '[]'
          ) AS licenses,
          (SELECT kid FROM signing_keys sk WHERE sk.manufacturer_id = m.id AND sk.status = 'ACTIVE' LIMIT 1) AS active_kid
        FROM manufacturers m
        LEFT JOIN manufacturer_licenses l ON l.manufacturer_id = m.id
        ${mfgFilter}
        GROUP BY m.id
        ORDER BY m.name ASC`,
        params
      );
      res.json({ status: 'success', manufacturers: rows });
    } catch (err) {
      res.status(500).json({ status: 'error', message: err.message });
    }
  }
);

/**
 * PATCH /api/manufacturers/:id/compliance [Role: admin ONLY]
 * Admin reviews Lab reports and approves/suspends facilities.
 */
router.patch(
  '/manufacturers/:id/compliance',
  requireRole('admin'),
  async (req, res) => {
    const { id } = req.params;
    const { audit_status, nabl_status, audit_expiry_date, monthly_unit_cap } = req.body || {};

    try {
      const { rows: existing } = await pool.query(
        'SELECT * FROM manufacturers WHERE id = $1',
        [id]
      );
      if (existing.length === 0) {
        return res.status(404).json({ status: 'error', message: 'Manufacturer not found' });
      }

      const curr = existing[0];
      const nextAuditStatus = audit_status || curr.audit_status;
      const nextNablStatus = nabl_status || curr.nabl_status;
      const nextExpiry = audit_expiry_date || curr.audit_expiry_date;
      const nextCap = monthly_unit_cap ?? curr.monthly_unit_cap;

      const { rows } = await pool.query(
        `UPDATE manufacturers
         SET audit_status = $1,
             nabl_status = $2,
             audit_expiry_date = $3,
             monthly_unit_cap = $4
         WHERE id = $5
         RETURNING *`,
        [nextAuditStatus, nextNablStatus, nextExpiry, nextCap, id]
      );

      const updated = rows[0];
      const tokenGenerationAllowed =
        updated.audit_status === 'COMPLIANT' &&
        updated.nabl_status === 'APPROVED' &&
        new Date(updated.audit_expiry_date).getTime() > Date.now();

      res.json({
        status: 'success',
        data: {
          manufacturer_id: updated.id,
          name: updated.name,
          audit_status: updated.audit_status,
          nabl_status: updated.nabl_status,
          audit_expiry_date: updated.audit_expiry_date,
          monthly_unit_cap: updated.monthly_unit_cap,
          token_generation_allowed: tokenGenerationAllowed,
        },
      });
    } catch (err) {
      res.status(400).json({ status: 'error', message: err.message });
    }
  }
);

/**
 * PATCH /api/batches/:id/recall [Role: admin ONLY]
 * Emergency batch recall trigger — Admin action based on Lab failure or regulatory order.
 */
router.patch(
  '/batches/:id/recall',
  requireRole('admin'),
  async (req, res) => {
    const { id } = req.params;
    const { recall_reason, is_recalled = true } = req.body || {};

    try {
      const { rows: batchRows } = await pool.query(
        `UPDATE batches
         SET is_recalled = $1,
             recall_reason = $2
         WHERE id = $3
         RETURNING id, is_recalled, recall_reason`,
        [Boolean(is_recalled), recall_reason || 'Regulatory Recall Triggered', id]
      );
      if (batchRows.length === 0) {
        return res.status(404).json({ status: 'error', message: 'Batch not found' });
      }

      let invalidatedUnits = 0;
      if (is_recalled) {
        const updateUnits = await pool.query(
          `UPDATE qr_units SET status = 'RECALLED' WHERE batch_id = $1 AND status != 'RECALLED'`,
          [id]
        );
        invalidatedUnits = updateUnits.rowCount;
      } else {
        const restoreUnits = await pool.query(
          `UPDATE qr_units SET status = 'ACTIVE' WHERE batch_id = $1 AND status = 'RECALLED'`,
          [id]
        );
        invalidatedUnits = restoreUnits.rowCount;
      }

      res.json({
        status: 'success',
        batch_id: id,
        is_recalled: Boolean(is_recalled),
        recall_reason: batchRows[0].recall_reason,
        invalidated_units: invalidatedUnits,
      });
    } catch (err) {
      res.status(400).json({ status: 'error', message: err.message });
    }
  }
);

/**
 * GET /api/logs?limit=50 [Role: admin ONLY]
 */
router.get('/logs', requireRole('admin'), async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
  try {
    const { rows } = await pool.query(
      `SELECT l.id AS log_id, l.unit_id, LEFT(l.device_hash, 12) || '...' AS device_hash,
              l.ip_subnet, l.verdict, l.scanned_at,
              b.product_name, b.verification_mode
       FROM scan_logs l
       JOIN qr_units q ON q.unit_id = l.unit_id
       JOIN batches b ON b.id = q.batch_id
       ORDER BY l.id DESC
       LIMIT $1`,
      [limit]
    );
    res.json({ status: 'success', logs: rows });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

export default router;
