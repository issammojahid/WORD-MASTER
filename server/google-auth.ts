import type { Express, Request, Response } from "express";
import { createHash, randomBytes } from "node:crypto";
import { authenticatedGuest } from "./game-wallet";
import { pool } from "./db";

const FALLBACK_ANDROID_CLIENT_ID =
  "652250708110-2e9btnc11rekee4q9gtl8qvks7edtmst.apps.googleusercontent.com";

type GoogleIdentity = { subject: string; email: string | null };

function allowedAudiences(): Set<string> {
  return new Set([
    FALLBACK_ANDROID_CLIENT_ID,
    process.env.GOOGLE_ANDROID_CLIENT_ID,
    process.env.GOOGLE_WEB_CLIENT_ID,
    ...(process.env.GOOGLE_OAUTH_CLIENT_IDS ?? "").split(","),
  ].map((value) => value?.trim()).filter((value): value is string => !!value));
}

async function verifyGoogleIdToken(idToken: unknown): Promise<GoogleIdentity | null> {
  if (typeof idToken !== "string" || idToken.length < 100 || idToken.length > 8192) return null;
  const url = new URL("https://oauth2.googleapis.com/tokeninfo");
  url.searchParams.set("id_token", idToken);
  const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) return null;
  const token = await response.json() as Record<string, unknown>;
  const expiresAt = Number(token.exp);
  const issuer = token.iss;
  if (
    typeof token.sub !== "string" || token.sub.length < 8 || token.sub.length > 255 ||
    typeof token.aud !== "string" || !allowedAudiences().has(token.aud) ||
    (issuer !== "accounts.google.com" && issuer !== "https://accounts.google.com") ||
    !Number.isFinite(expiresAt) || expiresAt <= Math.floor(Date.now() / 1000) ||
    (token.email_verified !== true && token.email_verified !== "true")
  ) return null;
  return {
    subject: token.sub,
    email: typeof token.email === "string" ? token.email.slice(0, 320) : null,
  };
}

function bearerToken(req: Request): string | null {
  return req.get("authorization")?.match(/^Bearer ([A-Za-z0-9_-]{40,128})$/)?.[1] ?? null;
}

function errorCode(error: unknown): string | undefined {
  return error && typeof error === "object" && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

function unavailable(res: Response) {
  return res.status(503).json({ error: "google_auth_unavailable" });
}

export function registerGoogleAuth(app: Express, authPool = pool) {
  app.get("/api/auth/google/status", async (req, res) => {
    try {
      const playerId = await authenticatedGuest(req, authPool);
      if (!playerId) return res.status(401).json({ error: "unauthorized" });
      const result = await authPool.query(
        "SELECT email FROM player_auth_identities WHERE provider='google' AND player_id=$1",
        [playerId],
      );
      const identity = result.rows[0];
      return res.json(identity
        ? { linked: true, provider: "google", email: identity.email ?? null }
        : { linked: false });
    } catch (error) {
      if (errorCode(error) === "42P01") return unavailable(res);
      return unavailable(res);
    }
  });

  app.post("/api/auth/google/link", async (req, res) => {
    const playerId = await authenticatedGuest(req, authPool).catch(() => null);
    if (!playerId) return res.status(401).json({ error: "unauthorized" });
    let identity: GoogleIdentity | null;
    try {
      identity = await verifyGoogleIdToken(req.body?.idToken);
    } catch {
      return unavailable(res);
    }
    if (!identity) return res.status(401).json({ error: "invalid_google_identity" });

    let client;
    try {
      client = await authPool.connect();
      await client.query("BEGIN");
      await client.query("SELECT id FROM player_profiles WHERE id=$1 FOR UPDATE", [playerId]);
      const bySubject = await client.query(
        "SELECT player_id FROM player_auth_identities WHERE provider='google' AND subject=$1 FOR UPDATE",
        [identity.subject],
      );
      if (bySubject.rows[0] && bySubject.rows[0].player_id !== playerId) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "google_account_already_linked" });
      }
      const byPlayer = await client.query(
        "SELECT subject FROM player_auth_identities WHERE provider='google' AND player_id=$1 FOR UPDATE",
        [playerId],
      );
      if (byPlayer.rows[0] && byPlayer.rows[0].subject !== identity.subject) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "player_already_linked" });
      }
      await client.query(
        "INSERT INTO player_auth_identities(provider,subject,player_id,email) VALUES('google',$1,$2,$3) ON CONFLICT(provider,subject) DO UPDATE SET email=excluded.email,updated_at=now()",
        [identity.subject, playerId, identity.email],
      );
      await client.query("COMMIT");
      return res.json({ linked: true, provider: "google", email: identity.email });
    } catch {
      await client?.query("ROLLBACK").catch(() => {});
      return unavailable(res);
    } finally {
      client?.release();
    }
  });

  app.post("/api/auth/google/sign-in", async (req, res) => {
    const currentPlayerId = await authenticatedGuest(req, authPool).catch(() => null);
    if (!currentPlayerId) return res.status(401).json({ error: "unauthorized" });
    let identity: GoogleIdentity | null;
    try {
      identity = await verifyGoogleIdToken(req.body?.idToken);
    } catch {
      return unavailable(res);
    }
    if (!identity) return res.status(401).json({ error: "invalid_google_identity" });

    let client;
    try {
      client = await authPool.connect();
      await client.query("BEGIN");
      const existing = await client.query(
        "SELECT player_id FROM player_auth_identities WHERE provider='google' AND subject=$1 FOR UPDATE",
        [identity.subject],
      );
      let playerId = existing.rows[0]?.player_id as string | undefined;
      if (!playerId) {
        const linkedElsewhere = await client.query(
          "SELECT subject FROM player_auth_identities WHERE provider='google' AND player_id=$1 FOR UPDATE",
          [currentPlayerId],
        );
        if (linkedElsewhere.rows[0] && linkedElsewhere.rows[0].subject !== identity.subject) {
          await client.query("ROLLBACK");
          return res.status(409).json({ error: "player_already_linked" });
        }
        playerId = currentPlayerId;
        await client.query(
          "INSERT INTO player_auth_identities(provider,subject,player_id,email) VALUES('google',$1,$2,$3) ON CONFLICT(provider,subject) DO NOTHING",
          [identity.subject, playerId, identity.email],
        );
        const raced = await client.query(
          "SELECT player_id FROM player_auth_identities WHERE provider='google' AND subject=$1",
          [identity.subject],
        );
        playerId = raced.rows[0]?.player_id ?? playerId;
      }

      const profile = await client.query("SELECT id FROM player_profiles WHERE id=$1", [playerId]);
      if (!profile.rows.length) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "player_profile_missing" });
      }
      const token = randomBytes(48).toString("base64url");
      const tokenHash = createHash("sha256").update(token).digest("hex");
      await client.query(
        "INSERT INTO player_auth_sessions(player_id,token_hash,expires_at) VALUES($1,$2,now()+interval '20 years')",
        [playerId, tokenHash],
      );
      await client.query("COMMIT");
      return res.json({ playerId, token, email: identity.email, linked: true });
    } catch {
      await client?.query("ROLLBACK").catch(() => {});
      return unavailable(res);
    } finally {
      client?.release();
    }
  });
}
