CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS manufacturers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(255) NOT NULL,
    audit_status VARCHAR(32) NOT NULL CHECK (audit_status IN ('COMPLIANT', 'SUSPENDED')),
    audit_expiry_date TIMESTAMP NOT NULL,
    nabl_status VARCHAR(32) NOT NULL CHECK (nabl_status IN ('APPROVED', 'REJECTED', 'EXPIRED')),
    monthly_unit_cap INTEGER NOT NULL DEFAULT 100000
);

CREATE TABLE IF NOT EXISTS manufacturer_licenses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    manufacturer_id UUID NOT NULL REFERENCES manufacturers(id) ON DELETE CASCADE,
    license_type VARCHAR(32) NOT NULL CHECK (license_type IN ('FSSAI', 'BIS', 'CDSCO', 'AGMARK')),
    license_number VARCHAR(64) NOT NULL,
    CONSTRAINT uq_license_type_number UNIQUE (license_type, license_number)
);
CREATE INDEX IF NOT EXISTS idx_mfg_licenses_mfg_id ON manufacturer_licenses(manufacturer_id);

CREATE TABLE IF NOT EXISTS signing_keys (
    kid VARCHAR(8) PRIMARY KEY,
    manufacturer_id UUID NOT NULL REFERENCES manufacturers(id) ON DELETE CASCADE,
    public_key_pem TEXT NOT NULL,
    private_key_pem TEXT NOT NULL,
    status VARCHAR(16) NOT NULL CHECK (status IN ('ACTIVE', 'ROTATED', 'REVOKED')),
    valid_from TIMESTAMP NOT NULL DEFAULT NOW(),
    valid_to TIMESTAMP NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_signing_keys_mfg_id ON signing_keys(manufacturer_id);

CREATE TABLE IF NOT EXISTS batches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    manufacturer_id UUID NOT NULL REFERENCES manufacturers(id) ON DELETE CASCADE,
    product_name VARCHAR(255) NOT NULL,
    locked_mrp NUMERIC(10, 2) NOT NULL,
    mfg_date DATE NOT NULL,
    expiry_date DATE NOT NULL,
    verification_mode VARCHAR(16) NOT NULL CHECK (verification_mode IN ('MODE_1', 'MODE_2', 'DUAL_QR')),
    reference_image_url TEXT NOT NULL,
    coa_status VARCHAR(32) NOT NULL DEFAULT 'VERIFIED' CHECK (coa_status IN ('VERIFIED', 'PENDING', 'FLAGGED')),
    coa_url VARCHAR(512),
    last_lab_test_date DATE,
    last_lab_test_scope VARCHAR(255),
    dispatched_at TIMESTAMP,
    is_recalled BOOLEAN NOT NULL DEFAULT FALSE,
    recall_reason TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_batches_mfg_id ON batches(manufacturer_id);
CREATE INDEX IF NOT EXISTS idx_batches_is_recalled ON batches(is_recalled);

CREATE TABLE IF NOT EXISTS qr_units (
    unit_id UUID PRIMARY KEY,
    batch_id UUID NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
    kid VARCHAR(8) NOT NULL REFERENCES signing_keys(kid),
    status VARCHAR(32) NOT NULL CHECK (status IN ('GENERATED', 'ACTIVE', 'CLAIMED', 'FLAGGED_CLONE', 'RECALLED', 'EXPIRED')),
    first_device_hash CHAR(64),
    first_claimed_at TIMESTAMPTZ,
    distinct_device_count INTEGER NOT NULL DEFAULT 0,
    unit_mode VARCHAR(16) NOT NULL DEFAULT 'MODE_1' CHECK (unit_mode IN ('MODE_1', 'MODE_2')),
    unit_label VARCHAR(32) NOT NULL DEFAULT 'STANDARD'
);
CREATE INDEX IF NOT EXISTS idx_qr_units_batch_id ON qr_units(batch_id);

-- Idempotent column/constraint upgrades for existing databases
ALTER TABLE batches DROP CONSTRAINT IF EXISTS batches_verification_mode_check;
ALTER TABLE batches ADD CONSTRAINT batches_verification_mode_check CHECK (verification_mode IN ('MODE_1', 'MODE_2', 'DUAL_QR'));
ALTER TABLE qr_units ADD COLUMN IF NOT EXISTS unit_mode VARCHAR(16) NOT NULL DEFAULT 'MODE_1';
ALTER TABLE qr_units ADD COLUMN IF NOT EXISTS unit_label VARCHAR(32) NOT NULL DEFAULT 'STANDARD';
ALTER TABLE manufacturer_applications ADD COLUMN IF NOT EXISTS licenses JSONB NOT NULL DEFAULT '[]';
ALTER TABLE batches ALTER COLUMN reference_image_url TYPE TEXT;

-- Convert TIMESTAMP columns to TIMESTAMPTZ (interpreting stored values as UTC)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'qr_units' AND column_name = 'first_claimed_at' AND data_type = 'timestamp without time zone'
  ) THEN
    ALTER TABLE qr_units ALTER COLUMN first_claimed_at TYPE TIMESTAMPTZ USING first_claimed_at AT TIME ZONE 'UTC';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'scan_logs' AND column_name = 'scanned_at' AND data_type = 'timestamp without time zone'
  ) THEN
    ALTER TABLE scan_logs ALTER COLUMN scanned_at TYPE TIMESTAMPTZ USING scanned_at AT TIME ZONE 'UTC';
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_qr_units_first_device_hash ON qr_units(first_device_hash);

CREATE TABLE IF NOT EXISTS unit_devices (
    unit_id UUID NOT NULL REFERENCES qr_units(unit_id) ON DELETE CASCADE,
    device_hash CHAR(64) NOT NULL,
    first_seen_at TIMESTAMP NOT NULL DEFAULT NOW(),
    PRIMARY KEY (unit_id, device_hash)
);

CREATE TABLE IF NOT EXISTS scan_logs (
    id BIGSERIAL PRIMARY KEY,
    unit_id UUID NOT NULL REFERENCES qr_units(unit_id) ON DELETE CASCADE,
    device_hash CHAR(64) NOT NULL,
    ip_subnet VARCHAR(45) NOT NULL,
    verdict VARCHAR(32) NOT NULL,
    scanned_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_scan_logs_unit_id ON scan_logs(unit_id);
CREATE INDEX IF NOT EXISTS idx_scan_logs_device_hash ON scan_logs(device_hash);
CREATE INDEX IF NOT EXISTS idx_scan_logs_scanned_at ON scan_logs(scanned_at);

CREATE TABLE IF NOT EXISTS idempotency_keys (
    key VARCHAR(128) PRIMARY KEY,
    response_status INTEGER NOT NULL,
    response_body JSONB NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    username VARCHAR(128) NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role VARCHAR(32) NOT NULL CHECK (role IN ('admin', 'lab', 'manufacturer', 'consumer')),
    manufacturer_id UUID REFERENCES manufacturers(id) ON DELETE SET NULL,
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS manufacturer_applications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_name VARCHAR(255) NOT NULL,
    license_type VARCHAR(32) CHECK (license_type IN ('FSSAI', 'BIS', 'CDSCO', 'AGMARK')),
    license_number VARCHAR(64),
    licenses JSONB NOT NULL DEFAULT '[]',
    requested_cap INTEGER NOT NULL DEFAULT 100000,
    contact_email VARCHAR(255) NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS lab_reports (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    manufacturer_id UUID NOT NULL REFERENCES manufacturers(id) ON DELETE CASCADE,
    batch_id UUID REFERENCES batches(id) ON DELETE SET NULL,
    submitted_by VARCHAR(128) NOT NULL,
    result VARCHAR(32) NOT NULL CHECK (result IN ('PASS', 'FAIL', 'PENDING')),
    test_date DATE NOT NULL DEFAULT CURRENT_DATE,
    test_scope VARCHAR(255) NOT NULL,
    notes TEXT,
    coa_url VARCHAR(512),
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

