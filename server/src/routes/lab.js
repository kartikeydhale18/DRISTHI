import { Router } from 'express';
import { pool } from '../../db/pool.js';
import { requireRole } from '../middleware/auth.js';

const router = Router();

/**
 * GET /api/lab/facilities-batches [Role: lab, admin]
 * Read-only list of manufacturers & batches so Lab can attach test reports.
 */
router.get('/facilities-batches', requireRole('lab', 'admin'), async (_req, res) => {
  try {
    const [mfgRes, batchRes] = await Promise.all([
      pool.query('SELECT id, name, audit_status, nabl_status FROM manufacturers ORDER BY name ASC'),
      pool.query(
        `SELECT b.id, b.manufacturer_id, b.product_name, b.coa_status, b.last_lab_test_date,
                b.last_lab_test_scope, m.name AS manufacturer_name
         FROM batches b
         JOIN manufacturers m ON m.id = b.manufacturer_id
         ORDER BY b.created_at DESC`
      ),
    ]);
    res.json({
      status: 'success',
      manufacturers: mfgRes.rows,
      batches: batchRes.rows,
    });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

/**
 * GET /api/lab/reports [Role: lab, admin]
 * List all NABL lab test reports.
 */
router.get('/reports', requireRole('lab', 'admin'), async (_req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT r.*, m.name AS manufacturer_name, b.product_name
      FROM lab_reports r
      JOIN manufacturers m ON m.id = r.manufacturer_id
      LEFT JOIN batches b ON b.id = r.batch_id
      ORDER BY r.created_at DESC
      LIMIT 100
    `);
    res.json({ status: 'success', reports: rows });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

/**
 * POST /api/lab/reports [Role: lab, admin]
 * Lab ONLY uploads test reports. Does NOT approve/suspend manufacturers or recall batches;
 * Admin reviews these reports to take enforcement action.
 */
router.post('/reports', requireRole('lab', 'admin'), async (req, res) => {
  const {
    manufacturer_id,
    batch_id = null,
    result = 'PASS',
    test_date,
    test_scope,
    notes = '',
    coa_url = '',
  } = req.body || {};

  if (!manufacturer_id || !test_scope) {
    return res.status(400).json({
      status: 'error',
      message: 'manufacturer_id and test_scope are required.',
    });
  }

  try {
    const effectiveDate = test_date || new Date().toISOString().slice(0, 10);
    const { rows } = await pool.query(
      `INSERT INTO lab_reports
         (manufacturer_id, batch_id, submitted_by, result, test_date, test_scope, notes, coa_url)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [
        manufacturer_id,
        batch_id || null,
        req.user?.username || 'lab',
        result,
        effectiveDate,
        test_scope,
        notes,
        coa_url || `https://mock-lab-portal.example/coa/verify/${Math.floor(100000 + Math.random() * 900000)}`,
      ]
    );

    // If linked to a specific batch, update the batch's CoA metadata shown to consumers
    if (batch_id) {
      const coaStatus =
        result === 'PASS' ? 'VERIFIED' : result === 'FAIL' ? 'FLAGGED' : 'PENDING';
      await pool.query(
        `UPDATE batches
         SET coa_status = $1,
             last_lab_test_date = $2,
             last_lab_test_scope = $3,
             coa_url = COALESCE(NULLIF($4, ''), coa_url)
         WHERE id = $5`,
        [coaStatus, effectiveDate, test_scope, coa_url, batch_id]
      );
    }

    res.status(201).json({ status: 'success', report: rows[0] });
  } catch (err) {
    res.status(400).json({ status: 'error', message: err.message });
  }
});

export default router;
