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
    verification_mode VARCHAR(16) NOT NULL CHECK (verification_mode IN ('MODE_1', 'MODE_2')),
    reference_image_url VARCHAR(512) NOT NULL,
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
    first_claimed_at TIMESTAMP,
    distinct_device_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_qr_units_batch_id ON qr_units(batch_id);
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
    scanned_at TIMESTAMP NOT NULL DEFAULT NOW()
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
