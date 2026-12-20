const ROLE_KEYS = () => ({
  [process.env.ADMIN_API_KEY || 'dristhi_admin_key_2026']: 'admin',
  [process.env.MANUFACTURER_API_KEY || 'dristhi_mfg_key_2026']: 'manufacturer',
  [process.env.LAB_API_KEY || 'dristhi_lab_key_2026']: 'lab',
});

/**
 * Enforce X-API-Key (or Bearer token) RBAC for protected admin/issuer routes.
 */
export function requireRole(...allowedRoles) {
  return (req, res, next) => {
    const rawKey =
      req.headers['x-api-key'] ||
      (req.headers.authorization?.startsWith('Bearer ')
        ? req.headers.authorization.slice(7).trim()
        : null);

    if (!rawKey) {
      return res.status(401).json({
        status: 'error',
        code: 'MISSING_API_KEY',
        message: 'X-API-Key header is required.',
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
    next();
  };
}
