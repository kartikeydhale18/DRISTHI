import { verifySessionToken } from '../crypto/ed25519.js';

const ROLE_KEYS = () => ({
  [process.env.ADMIN_API_KEY || 'dristhi_admin_key_2026']: 'admin',
  [process.env.MANUFACTURER_API_KEY || 'dristhi_mfg_key_2026']: 'manufacturer',
  [process.env.LAB_API_KEY || 'dristhi_lab_key_2026']: 'lab',
});

/**
 * Enforce authentication & RBAC via HttpOnly session cookie OR X-API-Key.
 */
export function requireRole(...allowedRoles) {
  return (req, res, next) => {
    // 1. Check HttpOnly session cookie first
    const sessionCookie = req.cookies?.dristhi_session;
    if (sessionCookie) {
      const user = verifySessionToken(sessionCookie);
      if (user) {
        if (!allowedRoles.includes(user.role)) {
          return res.status(403).json({
            status: 'error',
            code: 'FORBIDDEN_ROLE',
            message: `Role '${user.role}' is not authorized. Required: ${allowedRoles.join(', ')}.`,
          });
        }
        req.user = user;
        req.userRole = user.role;
        return next();
      }
    }

    // 2. Fallback to X-API-Key / Bearer for automated scripts & benchmarks
    const rawKey =
      req.headers['x-api-key'] ||
      (req.headers.authorization?.startsWith('Bearer ')
        ? req.headers.authorization.slice(7).trim()
        : null);

    if (!rawKey) {
      return res.status(401).json({
        status: 'error',
        code: 'UNAUTHENTICATED',
        message: 'Authentication required. Please log in.',
      });
    }

    const role = ROLE_KEYS()[rawKey];
    if (!role) {
      return res.status(401).json({
        status: 'error',
        code: 'INVALID_API_KEY',
        message: 'Invalid API key.',
      });
    }

    if (!allowedRoles.includes(role)) {
      return res.status(403).json({
        status: 'error',
        code: 'FORBIDDEN_ROLE',
        message: `Role '${role}' is not authorized. Required: ${allowedRoles.join(', ')}.`,
      });
    }

    req.userRole = role;
    req.user = { username: `apikey:${role}`, role, manufacturer_id: null };
    next();
  };
}
