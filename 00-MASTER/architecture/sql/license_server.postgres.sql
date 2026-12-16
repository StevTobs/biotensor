-- BIOTENSOR License Server — reference schema (BT-01.03.05). PostgreSQL 16.
-- Draft for approval. The implementation in BT-03 creates this through Alembic migrations;
-- this file is the design reference and is checked in CI by loading it into PostgreSQL.

CREATE EXTENSION IF NOT EXISTS citext;

CREATE TABLE organizations (
    id              uuid PRIMARY KEY,
    name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
    created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
    id              uuid PRIMARY KEY,
    email           citext NOT NULL UNIQUE,
    email_verified_at timestamptz,
    password_hash   text NOT NULL,                       -- Argon2id
    name            text NOT NULL,
    mfa_secret_enc  bytea,                               -- encrypted TOTP secret, required for bt_* roles
    accepted_terms_version text NOT NULL,
    marketing_opt_in boolean NOT NULL DEFAULT false,
    status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'locked', 'deleted')),
    created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE memberships (
    user_id         uuid NOT NULL REFERENCES users(id),
    organization_id uuid NOT NULL REFERENCES organizations(id),
    role            text NOT NULL CHECK (role IN ('org_owner', 'org_admin', 'org_member')),
    PRIMARY KEY (user_id, organization_id)
);

CREATE TABLE staff_roles (                               -- BIOTENSOR internal users
    user_id         uuid NOT NULL REFERENCES users(id),
    role            text NOT NULL CHECK (role IN ('bt_admin', 'bt_sales', 'bt_support')),
    PRIMARY KEY (user_id, role)
);

CREATE TABLE one_time_tokens (                           -- email verification, password reset
    token_hash      bytea PRIMARY KEY,                   -- SHA-256 of the token; the token itself is never stored
    user_id         uuid NOT NULL REFERENCES users(id),
    purpose         text NOT NULL CHECK (purpose IN ('verify_email', 'reset_password')),
    expires_at      timestamptz NOT NULL,
    used_at         timestamptz
);

CREATE TABLE licenses (
    id              uuid PRIMARY KEY,
    organization_id uuid NOT NULL REFERENCES organizations(id),
    product         text NOT NULL CHECK (product IN ('vision-forge', 'vision-runtime')),
    edition         text NOT NULL CHECK (edition IN ('lite', 'professional', 'enterprise', 'education', 'runtime-pro')),
    term            text NOT NULL CHECK (term IN ('trial', 'annual', 'lifetime', 'fixed')),  -- fixed = Education, end date set by staff
    seats           integer NOT NULL CHECK (seats >= 1),
    status          text NOT NULL DEFAULT 'active' CHECK (status IN ('pending', 'active', 'suspended', 'revoked')),
    starts_at       timestamptz,                         -- NULL until first activation when the term starts on activation (D-02)
    expires_at      timestamptz,                         -- NULL for lifetime
    order_reference text,
    created_by      uuid REFERENCES users(id),
    created_at      timestamptz NOT NULL DEFAULT now(),
    CHECK ((term = 'lifetime') = (expires_at IS NULL) OR starts_at IS NULL),
    CHECK (term <> 'trial' OR (edition = 'lite' AND seats = 1))
);
CREATE INDEX licenses_org_idx ON licenses (organization_id);
-- One Lite trial per organization.
CREATE UNIQUE INDEX one_trial_per_org ON licenses (organization_id) WHERE term = 'trial';

CREATE TABLE entitlement_sets (                          -- generated from the approved Feature Matrix
    edition         text NOT NULL,
    feature_key     text NOT NULL CHECK (feature_key ~ '^(forge|runtime)\.[a-z0-9_]+\.[a-z0-9_]+$'),
    value           jsonb NOT NULL CHECK (jsonb_typeof(value) IN ('boolean', 'number')),
    PRIMARY KEY (edition, feature_key)
);

CREATE TABLE devices (
    id              uuid PRIMARY KEY,
    fingerprint     char(64) NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
    public_key      text NOT NULL,
    label           text,
    first_seen_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE activations (
    id              uuid PRIMARY KEY,
    license_id      uuid NOT NULL REFERENCES licenses(id),
    seat_no         integer NOT NULL CHECK (seat_no >= 1),
    device_id       uuid NOT NULL REFERENCES devices(id),
    user_id         uuid REFERENCES users(id),
    status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deactivated', 'reset')),
    app_version     text,
    activated_at    timestamptz NOT NULL DEFAULT now(),
    last_refresh_at timestamptz,
    ended_at        timestamptz,
    CHECK ((status = 'active') = (ended_at IS NULL))
);
-- 1 Active Device per Seat, and one active activation per device per license.
CREATE UNIQUE INDEX one_active_device_per_seat ON activations (license_id, seat_no) WHERE status = 'active';
CREATE UNIQUE INDEX one_active_seat_per_device ON activations (license_id, device_id) WHERE status = 'active';
CREATE INDEX activations_device_idx ON activations (device_id);

CREATE TABLE leases (
    id              uuid PRIMARY KEY,
    activation_id   uuid NOT NULL REFERENCES activations(id),
    key_id          text NOT NULL,
    issued_at       timestamptz NOT NULL,
    refresh_after   timestamptz NOT NULL,
    expires_at      timestamptz NOT NULL,
    device_time     timestamptz,                         -- reported at refresh; used to flag clock rollback
    CHECK (issued_at < refresh_after AND refresh_after <= expires_at)
);
CREATE INDEX leases_activation_idx ON leases (activation_id, issued_at DESC);

CREATE TABLE signing_keys (                              -- public part only; private keys live in the secret store
    key_id          text PRIMARY KEY,
    purpose         text NOT NULL CHECK (purpose IN ('lease', 'model_package', 'access_token')),
    public_key      text NOT NULL,
    status          text NOT NULL CHECK (status IN ('active', 'retiring', 'revoked')),
    created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE idempotency_keys (                          -- safe retries of POST requests
    key             uuid PRIMARY KEY,
    user_id         uuid,
    request_hash    bytea NOT NULL,
    response_status integer NOT NULL,
    response_body   jsonb NOT NULL,
    created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE downloads (
    id              bigserial PRIMARY KEY,
    user_id         uuid NOT NULL REFERENCES users(id),
    product         text NOT NULL,
    version         text NOT NULL,
    created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_log (                                 -- append-only; the app role has INSERT and SELECT only
    id              bigserial PRIMARY KEY,
    at              timestamptz NOT NULL DEFAULT now(),
    actor_user_id   uuid REFERENCES users(id),
    actor_ip        inet,
    action          text NOT NULL,                       -- e.g. license.issue, license.suspend, activation.reset
    target_type     text NOT NULL,
    target_id       text NOT NULL,
    detail          jsonb NOT NULL DEFAULT '{}'::jsonb,
    request_id      text
);
CREATE INDEX audit_target_idx ON audit_log (target_type, target_id, at DESC);
