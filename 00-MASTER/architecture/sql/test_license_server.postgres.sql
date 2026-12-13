-- Constraint tests for license_server.postgres.sql. Run after loading the schema:
--   psql -v ON_ERROR_STOP=1 -f license_server.postgres.sql -f test_license_server.postgres.sql
-- Each block must raise the expected error; otherwise the test fails the run.

INSERT INTO organizations (id, name) VALUES ('00000000-0000-0000-0000-000000000001', 'Example Org');
INSERT INTO users (id, email, password_hash, name, accepted_terms_version)
VALUES ('00000000-0000-0000-0000-0000000000a1', 'Owner@Example.com', 'argon2id$example', 'Owner', 'eula-0.1');
INSERT INTO licenses (id, organization_id, product, edition, term, seats, starts_at, expires_at)
VALUES ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-000000000001', 'vision-forge', 'professional', 'annual', 1,
        '2026-12-13', '2027-12-13');
INSERT INTO devices (id, fingerprint, public_key) VALUES
 ('00000000-0000-0000-0000-0000000000d1', repeat('a', 64), 'pk1'),
 ('00000000-0000-0000-0000-0000000000d2', repeat('b', 64), 'pk2');
INSERT INTO activations (id, license_id, seat_no, device_id)
VALUES ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000b1', 1, '00000000-0000-0000-0000-0000000000d1');

DO $$ BEGIN   -- email is case-insensitive unique
  INSERT INTO users (id, email, password_hash, name, accepted_terms_version)
  VALUES ('00000000-0000-0000-0000-0000000000a2', 'owner@example.com', 'x', 'Dup', 'eula-0.1');
  RAISE EXCEPTION 'FAIL: duplicate email accepted';
EXCEPTION WHEN unique_violation THEN RAISE NOTICE 'PASS duplicate email rejected'; END $$;

DO $$ BEGIN   -- 1 Active Device per Seat
  INSERT INTO activations (id, license_id, seat_no, device_id)
  VALUES ('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000000b1', 1, '00000000-0000-0000-0000-0000000000d2');
  RAISE EXCEPTION 'FAIL: second active device on one seat accepted';
EXCEPTION WHEN unique_violation THEN RAISE NOTICE 'PASS second device on seat rejected'; END $$;

-- Deactivate, then the seat can be used by another device (move machine).
UPDATE activations SET status = 'deactivated', ended_at = now() WHERE id = '00000000-0000-0000-0000-0000000000c1';
INSERT INTO activations (id, license_id, seat_no, device_id)
VALUES ('00000000-0000-0000-0000-0000000000c3', '00000000-0000-0000-0000-0000000000b1', 1, '00000000-0000-0000-0000-0000000000d2');

DO $$ BEGIN   -- active row must not have ended_at
  UPDATE activations SET ended_at = now() WHERE id = '00000000-0000-0000-0000-0000000000c3';
  RAISE EXCEPTION 'FAIL: active activation with ended_at accepted';
EXCEPTION WHEN check_violation THEN RAISE NOTICE 'PASS active/ended consistency enforced'; END $$;

INSERT INTO licenses (id, organization_id, product, edition, term, seats)
VALUES ('00000000-0000-0000-0000-0000000000b2', '00000000-0000-0000-0000-000000000001', 'vision-forge', 'lite', 'trial', 1);

DO $$ BEGIN   -- one trial per organization
  INSERT INTO licenses (id, organization_id, product, edition, term, seats)
  VALUES ('00000000-0000-0000-0000-0000000000b3', '00000000-0000-0000-0000-000000000001', 'vision-forge', 'lite', 'trial', 1);
  RAISE EXCEPTION 'FAIL: second trial accepted';
EXCEPTION WHEN unique_violation THEN RAISE NOTICE 'PASS second trial rejected'; END $$;

DO $$ BEGIN   -- trial must be Lite with 1 seat
  INSERT INTO organizations (id, name) VALUES ('00000000-0000-0000-0000-000000000002', 'Other');
  INSERT INTO licenses (id, organization_id, product, edition, term, seats)
  VALUES ('00000000-0000-0000-0000-0000000000b4', '00000000-0000-0000-0000-000000000002', 'vision-forge', 'enterprise', 'trial', 5);
  RAISE EXCEPTION 'FAIL: enterprise trial accepted';
EXCEPTION WHEN check_violation THEN RAISE NOTICE 'PASS non-Lite trial rejected'; END $$;

DO $$ BEGIN   -- lease timeline must be ordered
  INSERT INTO leases (id, activation_id, key_id, issued_at, refresh_after, expires_at)
  VALUES ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000c3', 'lease-2026-1',
          '2027-01-01', '2026-12-01', '2027-02-01');
  RAISE EXCEPTION 'FAIL: unordered lease accepted';
EXCEPTION WHEN check_violation THEN RAISE NOTICE 'PASS unordered lease rejected'; END $$;

DO $$ BEGIN   -- entitlement key format
  INSERT INTO entitlement_sets VALUES ('lite', 'Forge Export', 'true');
  RAISE EXCEPTION 'FAIL: bad entitlement key accepted';
EXCEPTION WHEN check_violation THEN RAISE NOTICE 'PASS bad entitlement key rejected'; END $$;
