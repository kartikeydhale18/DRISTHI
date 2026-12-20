import { Router } from 'express';
import { pool } from '../../db/pool.js';
import { requireRole } from '../middleware/auth.js';

const router = Router();

/**
 * GET /api/manufacturers
 * List manufacturers with their licenses and active key status.
 */
router.get(
  '/manufacturers',
  requireRole('admin', 'manufacturer', 'lab'),
  async (_req, res) => {
    try {
      const { rows } = await pool.query(`
        SELECT m.*,
          COALESCE(
            json_agg(DISTINCT jsonb_build_object('license_type', l.license_type, 'license_number', l.license_number))
            FILTER (WHERE l.id IS NOT NULL), '[]'
          ) AS licenses,
          (SELECT kid FROM signing_keys sk WHERE sk.manufacturer_id = m.id AND sk.status = 'ACTIVE' LIMIT 1) AS active_kid
        FROM manufacturers m
        LEFT JOIN manufacturer_licenses l ON l.manufacturer_id = m.id
        GROUP BY m.id
        ORDER BY m.name ASC
      `);
      res.json({ status: 'success', manufacturers: rows });
    } catch (err) {
      res.status(500).json({ status: 'error', message: err.message });
    }
  }
);

/**
 * PATCH /api/manufacturers/:id/compliance [Role: admin, lab]
 * Toggle audit_status ('COMPLIANT' | 'SUSPENDED') and/or nabl_status ('APPROVED' | 'REJECTED' | 'EXPIRED').
 */
router.patch(
  '/manufacturers/:id/compliance',
  requireRole('admin', 'lab'),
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
 * PATCH /api/batches/:id/recall [Role: admin, lab]
 * Emergency batch recall trigger — invalidates all units on next scan.
 */
router.patch(
  '/batches/:id/recall',
  requireRole('admin', 'lab'),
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
 * GET /api/logs?limit=50 [Role: admin]
 * Chronological audit log feed.
 */
router.get('/logs', requireRole('admin'), async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
  try {
    const { rows } = await pool.query(
      `SELECT id AS log_id, unit_id, LEFT(device_hash, 12) || '...' AS device_hash,
              ip_subnet, verdict, scanned_at
       FROM scan_logs
       ORDER BY id DESC
       LIMIT $1`,
      [limit]
    );
    res.json({ status: 'success', logs: rows });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

export default router;
