BEGIN;

CREATE TABLE IF NOT EXISTS weekly_leaderboard_periods (
  week_start date PRIMARY KEY,
  week_end date NOT NULL,
  settled_at timestamptz NOT NULL DEFAULT now(),
  CHECK (week_end = week_start + 7)
);

CREATE TABLE IF NOT EXISTS weekly_leaderboard_rewards (
  week_start date NOT NULL REFERENCES weekly_leaderboard_periods(week_start) ON DELETE CASCADE,
  player_id varchar NOT NULL REFERENCES player_profiles(id) ON DELETE CASCADE,
  rank integer NOT NULL CHECK (rank BETWEEN 1 AND 100),
  score integer NOT NULL CHECK (score >= 0),
  wins integer NOT NULL DEFAULT 0 CHECK (wins >= 0),
  coins integer NOT NULL CHECK (coins > 0),
  item_kind text CHECK (item_kind IN ('skin', 'frame')),
  item_id text,
  claimed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (week_start, player_id),
  UNIQUE (week_start, rank),
  CHECK ((item_kind IS NULL) = (item_id IS NULL))
);

CREATE INDEX IF NOT EXISTS weekly_leaderboard_rewards_pending_idx
  ON weekly_leaderboard_rewards (player_id, week_start DESC)
  WHERE claimed_at IS NULL;

ALTER TABLE weekly_leaderboard_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE weekly_leaderboard_rewards ENABLE ROW LEVEL SECURITY;

COMMIT;
