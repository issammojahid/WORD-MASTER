BEGIN;

CREATE TABLE IF NOT EXISTS player_auth_identities (
  provider text NOT NULL CHECK (provider = 'google'),
  subject text NOT NULL,
  player_id varchar NOT NULL REFERENCES player_profiles(id) ON DELETE CASCADE,
  email text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, subject),
  CONSTRAINT player_auth_identities_provider_player_unique UNIQUE (provider, player_id)
);
CREATE INDEX IF NOT EXISTS player_auth_identities_player_idx
  ON player_auth_identities (player_id);

CREATE TABLE IF NOT EXISTS player_auth_sessions (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,
  player_id varchar NOT NULL REFERENCES player_profiles(id) ON DELETE CASCADE,
  token_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS player_auth_sessions_token_hash_unique
  ON player_auth_sessions (token_hash);
CREATE INDEX IF NOT EXISTS player_auth_sessions_player_expiry_idx
  ON player_auth_sessions (player_id, expires_at);

ALTER TABLE player_auth_identities ENABLE ROW LEVEL SECURITY;
ALTER TABLE player_auth_sessions ENABLE ROW LEVEL SECURITY;

COMMIT;
