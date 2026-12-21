import { Router } from 'express';
import { pool } from '../../db/pool.js';
import {
  createSessionToken,
  hashPassword,
  verifyPassword,
  verifySessionToken,
} from '../crypto/ed25519.js';

const router = Router();

function setSessionCookie(res, user) {
  const token = createSessionToken(user);
  res.cookie('dristhi_session', token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 24 * 60 * 60 * 1000,
  });
}

/**
 * POST /api/auth/login
 * Authenticates admin, lab, manufacturer, or consumer with scrypt-hashed password.
 */
router.post('/login', async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ status: 'error', message: 'Username and password are required.' });
  }

  try {
    const { rows } = await pool.query(
      'SELECT id, username, password_hash, role, manufacturer_id FROM users WHERE username = $1',
      [String(username).trim()]
    );
    if (rows.length === 0 || !verifyPassword(String(password), rows[0].password_hash)) {
      return res.status(401).json({ status: 'error', message: 'Invalid username or password.' });
    }

    const user = {
      id: rows[0].id,
      username: rows[0].username,
      role: rows[0].role,
      manufacturer_id: rows[0].manufacturer_id,
    };
    setSessionCookie(res, user);
    res.json({ status: 'success', user });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

/**
 * POST /api/auth/logout
 */
router.post('/logout', (_req, res) => {
  res.clearCookie('dristhi_session');
  res.json({ status: 'success' });
});

/**
 * GET /api/auth/me
 */
router.get('/me', (req, res) => {
  const token = req.cookies?.dristhi_session;
  const user = token ? verifySessionToken(token) : null;
  res.json({ status: 'success', user });
});

/**
 * POST /api/auth/register-consumer
 * Optional consumer account registration (zero-login scanning still works without an account).
 */
router.post('/register-consumer', async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password || String(password).length < 6) {
    return res.status(400).json({
      status: 'error',
      message: 'Username and a password (min 6 characters) are required.',
    });
  }

  try {
    const cleanUser = String(username).trim().toLowerCase();
    const { rows: existing } = await pool.query(
      'SELECT id FROM users WHERE username = $1',
      [cleanUser]
    );
    if (existing.length > 0) {
      return res.status(409).json({ status: 'error', message: 'Username already exists.' });
    }

    const { rows } = await pool.query(
      `INSERT INTO users (username, password_hash, role, manufacturer_id)
       VALUES ($1, $2, 'consumer', NULL)
       RETURNING id, username, role, manufacturer_id`,
      [cleanUser, hashPassword(String(password))]
    );

    const user = rows[0];
    setSessionCookie(res, user);
    res.status(201).json({ status: 'success', user });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

/**
 * POST /api/manufacturer-applications
 * Public factory registration form — reviewed & approved by Admin.
 */
router.post('/manufacturer-applications', async (req, res) => {
  const {
    company_name,
    license_type = 'FSSAI',
    license_number,
    licenses,
    requested_cap = 100000,
    contact_email,
  } = req.body || {};

  // Normalize either an array of { license_type, license_number } or single license fields
  let normalizedLicenses = [];
  if (Array.isArray(licenses)) {
    normalizedLicenses = licenses
      .filter((l) => l && l.license_type && String(l.license_number || '').trim())
      .map((l) => ({
        license_type: String(l.license_type).trim().toUpperCase(),
        license_number: String(l.license_number).trim(),
      }));
  }
  if (normalizedLicenses.length === 0 && license_number) {
    normalizedLicenses = [
      {
        license_type: String(license_type).trim().toUpperCase(),
        license_number: String(license_number).trim(),
      },
    ];
  }

  if (!company_name || normalizedLicenses.length === 0 || !contact_email) {
    return res.status(400).json({
      status: 'error',
      message: 'company_name, at least one regulatory license number, and contact_email are required.',
    });
  }

  const primary = normalizedLicenses[0];

  try {
    const { rows } = await pool.query(
      `INSERT INTO manufacturer_applications
         (company_name, license_type, license_number, licenses, requested_cap, contact_email)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [
        String(company_name).trim(),
        primary.license_type,
        primary.license_number,
        JSON.stringify(normalizedLicenses),
        Math.max(Number(requested_cap) || 100000, 1000),
        String(contact_email).trim(),
      ]
    );
    res.status(201).json({ status: 'success', application: rows[0] });
  } catch (err) {
    res.status(400).json({ status: 'error', message: err.message });
  }
});

export default router;
