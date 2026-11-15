import cron from "node-cron";
import type { Express, Request } from "express";
import type { CoinDatabase, CoinSql } from "./coin-entry-ledger";
import { changeGameCoins, isUnifiedWallet, readGameCoins } from "./game-wallet-ledger";
import { AVATAR_CATALOG, COSMETIC_CATALOG } from "../shared/cosmetics";
import { getStoreOffer } from "../constants/store-economy";
import {
  WEEKLY_COIN_TIERS,
  WEEKLY_LEADERBOARD_SEASON_START,
  WEEKLY_PRIZE_SLOTS,
  weeklyCosmeticPrize,
  weeklyPrizeSlot,
} from "../shared/weekly-leaderboard";

type ReleaseDependencies = {
  transactions: CoinDatabase;
  authenticate: (req: Request) => Promise<string | null>;
};

const weeklyCoinCase = `CASE ${WEEKLY_COIN_TIERS.map((tier) => `WHEN rank BETWEEN ${tier.from} AND ${tier.to} THEN ${tier.coins}`).join(" ")} ELSE 0 END`;

function localDate(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Casablanca", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  return `${parts.find((part) => part.type === "year")!.value}-${parts.find((part) => part.type === "month")!.value}-${parts.find((part) => part.type === "day")!.value}`;
}

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function mondayFor(date: string): string {
  const value = new Date(`${date}T00:00:00.000Z`);
  const day = value.getUTCDay();
  value.setUTCDate(value.getUTCDate() - ((day + 6) % 7));
  return value.toISOString().slice(0, 10);
}

function weeklyWeekStart(now: Date): string {
  const current = mondayFor(localDate(now));
  return current < WEEKLY_LEADERBOARD_SEASON_START ? WEEKLY_LEADERBOARD_SEASON_START : current;
}

function casablancaMidnightUtc(date: string): Date {
  const [year, month, day] = date.split("-").map(Number);
  const target = Date.UTC(year, month - 1, day);
  let result = target;
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Casablanca", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const parts = format.formatToParts(new Date(result));
    const value = (key: string) => Number(parts.find((part) => part.type === key)!.value);
    const observed = Date.UTC(value("year"), value("month") - 1, value("day"), value("hour"), value("minute"), value("second"));
    result += target - observed;
  }
  return new Date(result);
}

async function settleWeek(transactions: CoinDatabase, weekStart: string): Promise<void> {
  const weekEnd = addDays(weekStart, 7);
  const start = casablancaMidnightUtc(weekStart).toISOString();
  const end = casablancaMidnightUtc(weekEnd).toISOString();
  const slot = weeklyPrizeSlot(weekStart);
  const championSkin = WEEKLY_PRIZE_SLOTS[slot].championSkin;
  await transactions.transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`weekly-leaderboard:${weekStart}`]);
    const exists = await tx.query("SELECT week_start FROM weekly_leaderboard_periods WHERE week_start=$1::date", [weekStart]);
    if (exists.rows.length) return;

    await tx.query("INSERT INTO weekly_leaderboard_periods(week_start,week_end) VALUES($1::date,$2::date)", [weekStart, weekEnd]);
    await tx.query(`
      WITH totals AS (
        SELECT p.player_id, SUM(p.score)::integer AS score,
               COUNT(*) FILTER (WHERE p.final_rank=1)::integer AS wins
          FROM online_matches m
          JOIN online_match_participants p ON p.match_id=m.id
          JOIN player_profiles profile ON profile.id=p.player_id
         WHERE m.mode='random' AND m.status='completed' AND m.completed_at IS NOT NULL
           AND m.completed_at >= timezone('UTC',$2::timestamptz)
           AND m.completed_at < timezone('UTC',$3::timestamptz)
           AND p.abandoned=false
         GROUP BY p.player_id
      ), ranked AS (
        SELECT player_id, score, wins,
               row_number() OVER (ORDER BY score DESC,wins DESC,player_id ASC)::integer AS rank
          FROM totals
      ), winners AS (
        SELECT *, ${weeklyCoinCase} AS coins
          FROM ranked WHERE rank<=100
      )
      INSERT INTO weekly_leaderboard_rewards(week_start,player_id,rank,score,wins,coins,item_kind,item_id)
      SELECT $1::date, player_id, rank, score, wins, coins,
             CASE WHEN rank=1 THEN 'skin' WHEN rank IN (2,3) THEN 'frame' ELSE NULL END,
             CASE WHEN rank=1 THEN $4::text
                  WHEN rank=2 THEN 'weekly_silver_' || $5::text
                  WHEN rank=3 THEN 'weekly_bronze_' || $5::text
                  ELSE NULL END
        FROM winners
      ON CONFLICT (week_start,player_id) DO NOTHING
    `, [weekStart, start, end, championSkin, slot + 1]);
  });

}

export async function settleClosedWeeklyLeaderboard(transactions: CoinDatabase, now = new Date()): Promise<void> {
  const currentWeek = mondayFor(localDate(now));
  let weekStart = WEEKLY_LEADERBOARD_SEASON_START;
  while (weekStart < currentWeek) {
    await settleWeek(transactions, weekStart);
    weekStart = addDays(weekStart, 7);
  }
}

function rewardDetails(row: Record<string, unknown>) {
  const itemId = typeof row.item_id === "string" ? row.item_id : null;
  const rank = Number(row.rank);
  const slot = weeklyPrizeSlot(String(row.week_start).slice(0, 10));
  const cosmetic = weeklyCosmeticPrize(rank, slot);
  return {
    weekStart: String(row.week_start).slice(0, 10),
    rank,
    score: Number(row.score),
    wins: Number(row.wins),
    coins: Number(row.coins),
    itemKind: typeof row.item_kind === "string" ? row.item_kind : null,
    itemId,
    itemName: cosmetic?.name ?? null,
    claimed: row.claimed_at !== null && row.claimed_at !== undefined,
  };
}

export function registerReleaseRoutes(app: Express, database: CoinSql, dependencies?: ReleaseDependencies) {
  app.get('/api/store/catalog',(_req,res)=>res.json({version:'economy-2027-v1',items:[...AVATAR_CATALOG,...COSMETIC_CATALOG].map(item=>({id:item.id,...getStoreOffer(item.id)}))}));

  app.get("/api/leaderboard", async (req, res) => {
    try {
      const country = req.query.country;
      if (country !== undefined && (typeof country !== "string" || !/^([A-Z]{2})$/.test(country))) return res.status(400).json({ error: "invalid_country" });
      const period = req.query.period === "weekly" ? "weekly" : "all-time";
      if (period === "weekly") {
        const weekStart = weeklyWeekStart(new Date());
        const weekEnd = addDays(weekStart, 7);
        const start = casablancaMidnightUtc(weekStart).toISOString();
        const end = casablancaMidnightUtc(weekEnd).toISOString();
        const result = await database.query(`
          WITH totals AS (
            SELECT p.player_id, SUM(p.score)::integer AS score,
                   COUNT(*) FILTER (WHERE p.final_rank=1)::integer AS wins
              FROM online_matches m
              JOIN online_match_participants p ON p.match_id=m.id
              JOIN player_profiles profile ON profile.id=p.player_id
             WHERE m.mode='random' AND m.status='completed' AND m.completed_at IS NOT NULL
               AND m.completed_at >= timezone('UTC',$1::timestamptz)
               AND m.completed_at < timezone('UTC',$2::timestamptz)
               AND p.abandoned=false AND ($3::text IS NULL OR profile.country=$3)
             GROUP BY p.player_id
          ), ranked AS (
            SELECT profile.name, profile.country, totals.score, totals.wins, profile.equipped_skin AS "skinId",
                   row_number() OVER (ORDER BY totals.score DESC,totals.wins DESC,totals.player_id ASC)::integer AS rank
              FROM totals JOIN player_profiles profile ON profile.id=totals.player_id
          )
          SELECT rank,name,country,score,wins,"skinId",
                 ${weeklyCoinCase} AS "rewardCoins",
                 CASE WHEN rank=1 THEN $4::text WHEN rank=2 THEN 'weekly_silver_' || $5::text
                      WHEN rank=3 THEN 'weekly_bronze_' || $5::text ELSE NULL END AS "rewardItemId"
            FROM ranked WHERE rank<=100 ORDER BY rank
        `, [start, end, country ?? null, WEEKLY_PRIZE_SLOTS[weeklyPrizeSlot(weekStart)].championSkin, weeklyPrizeSlot(weekStart) + 1]);
        return res.json({
          period,
          entries: result.rows,
          weekStart,
          weekEnd,
          endsAt: casablancaMidnightUtc(weekEnd).toISOString(),
          coinTiers: WEEKLY_COIN_TIERS,
          updatedAt: new Date().toISOString(),
        });
      }

      const result = await database.query(
        `SELECT row_number() OVER(ORDER BY total_score DESC,wins DESC,id ASC)::int AS rank,name,country,total_score AS score,wins,equipped_skin AS "skinId" FROM player_profiles WHERE ($1::text IS NULL OR country=$1) ORDER BY total_score DESC,wins DESC,id ASC LIMIT 50`,
        [country ?? null],
      );
      return res.json({ entries: result.rows, updatedAt: new Date().toISOString() });
    } catch {
      return res.status(503).json({ error: "leaderboard_unavailable" });
    }
  });

  app.get("/api/leaderboard/weekly/reward", async (req, res) => {
    try {
      if (!dependencies) return res.status(503).json({ error: "weekly_reward_unavailable" });
      const playerId = await dependencies.authenticate(req);
      if (!playerId) return res.status(401).json({ error: "unauthorized" });
      const result = await database.query(
        "SELECT week_start,rank,score,wins,coins,item_kind,item_id,claimed_at FROM weekly_leaderboard_rewards WHERE player_id=$1 AND claimed_at IS NULL ORDER BY week_start DESC LIMIT 1",
        [playerId],
      );
      return res.json({ reward: result.rows[0] ? rewardDetails(result.rows[0]) : null });
    } catch {
      return res.status(503).json({ error: "weekly_reward_unavailable" });
    }
  });

  app.post("/api/leaderboard/weekly/reward/:weekStart/claim", async (req, res) => {
    if (!dependencies) return res.status(503).json({ error: "weekly_reward_unavailable" });
    const playerId = await dependencies.authenticate(req).catch(() => null);
    if (!playerId) return res.status(401).json({ error: "unauthorized" });
    const weekStart = req.params.weekStart;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) return res.status(400).json({ error: "invalid_week" });
    try {
      const result = await dependencies.transactions.transaction(async (tx) => {
        const row = (await tx.query(
          "SELECT week_start,rank,score,wins,coins,item_kind,item_id,claimed_at FROM weekly_leaderboard_rewards WHERE week_start=$1::date AND player_id=$2 FOR UPDATE",
          [weekStart, playerId],
        )).rows[0];
        if (!row) throw new Error("reward_not_found");
        if (row.claimed_at) return { ...rewardDetails(row), coinsBalance: await readGameCoins(tx, playerId), alreadyClaimed: true };

        const reward = rewardDetails(row);
        const coinsBalance = await changeGameCoins(tx, playerId, reward.coins);
        if (reward.itemId) {
          const profile = (await tx.query("SELECT owned_skins,owned_cosmetics FROM player_profiles WHERE id=$1 FOR UPDATE", [playerId])).rows[0];
          if (!profile) throw new Error("player_missing");
          if (reward.itemKind === "skin") {
            const owned = Array.isArray(profile.owned_skins) ? profile.owned_skins.filter((item): item is string => typeof item === "string") : [];
            if (!owned.includes(reward.itemId)) owned.push(reward.itemId);
            await tx.query("UPDATE player_profiles SET owned_skins=$2::jsonb,updated_at=now() WHERE id=$1", [playerId, JSON.stringify(owned)]);
          } else if (reward.itemKind === "frame") {
            const inventory = profile.owned_cosmetics && typeof profile.owned_cosmetics === "object" ? profile.owned_cosmetics as Record<string, unknown> : {};
            const frames = Array.isArray(inventory.frame) ? inventory.frame.filter((item): item is string => typeof item === "string") : ["basic_frame"];
            if (!frames.includes(reward.itemId)) frames.push(reward.itemId);
            await tx.query("UPDATE player_profiles SET owned_cosmetics=jsonb_set(COALESCE(owned_cosmetics,'{}'::jsonb),'{frame}',$2::jsonb,true),updated_at=now() WHERE id=$1", [playerId, JSON.stringify(frames)]);
          }
        }

        if (await isUnifiedWallet(tx, playerId)) {
          await tx.query(
            "INSERT INTO game_wallet_operations(player_id,operation_id,kind,amount,result) VALUES($1,$2,'weekly_leaderboard_reward',$3,$4::jsonb)",
            [playerId, `weekly_reward:${weekStart}`, reward.coins, JSON.stringify({ coins: coinsBalance, rank: reward.rank, itemId: reward.itemId })],
          );
        }
        await tx.query("UPDATE weekly_leaderboard_rewards SET claimed_at=now() WHERE week_start=$1::date AND player_id=$2", [weekStart, playerId]);
        return { ...reward, coinsBalance, alreadyClaimed: false };
      });
      return res.json({ reward: result });
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (message === "reward_not_found") return res.status(404).json({ error: message });
      return res.status(503).json({ error: "weekly_reward_unavailable" });
    }
  });

  if (dependencies) {
    cron.schedule("5 0 * * 1", () => {
      void settleClosedWeeklyLeaderboard(dependencies.transactions).catch((error) => console.error("[weekly-leaderboard] settlement failed", error));
    }, { timezone: "Africa/Casablanca" });
    void settleClosedWeeklyLeaderboard(dependencies.transactions).catch((error) => console.error("[weekly-leaderboard] startup settlement check failed", error));
  }
}
