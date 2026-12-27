import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { clearSession, getSession, updateSession } from "@tanstack/react-start/server";
import { getDatabase } from "./database.server";

type AdminSession = { authenticated: boolean };
type LoginAttempt = {
  count: number;
  startedAt: number;
  blockedUntil: number;
};

const pinLength = 6;
const attemptWindowMs = 15 * 60 * 1000;
const maximumAttempts = 5;
const lockoutMs = 15 * 60 * 1000;
const loginAttempts = new Map<string, LoginAttempt>();

function adminDataPath(fileName: string): string {
  return resolve(process.env.VERDEMAR_ADMIN_DATA_DIR?.trim() || "data", fileName);
}

function readSecret(path: string, pattern: RegExp): string | undefined {
  try {
    const secret = readFileSync(path, "utf8").trim();
    if (!pattern.test(secret)) throw new Error("Um arquivo de acesso do painel está inválido.");
    return secret;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function getStoredSecret(name: string): Promise<string | undefined> {
  const { rows } = await getDatabase().query<{ secret_value: string }>(
    "SELECT secret_value FROM admin_secrets WHERE secret_name = $1",
    [name],
  );
  return rows[0]?.secret_value;
}

async function saveStoredSecret(name: string, value: string): Promise<void> {
  await getDatabase().query(
    `INSERT INTO admin_secrets (secret_name, secret_value) VALUES ($1, $2)
     ON CONFLICT(secret_name) DO UPDATE SET secret_value = excluded.secret_value`,
    [name, value],
  );
}

async function getAdminPin(): Promise<string> {
  const storedPin = await getStoredSecret("admin_pin");
  if (storedPin !== undefined) {
    if (!/^\d{6}$/.test(storedPin)) throw new Error("O PIN salvo no banco está inválido.");
    return storedPin;
  }

  const configuredPin = process.env.VERDEMAR_ADMIN_PIN?.trim();
  if (configuredPin && !/^\d{6}$/.test(configuredPin)) {
    throw new Error("VERDEMAR_ADMIN_PIN precisa conter exatamente seis dígitos.");
  }
  const legacyPin = readSecret(adminDataPath("admin-pin.txt"), /^\d{6}$/);
  const initialPin =
    legacyPin ?? configuredPin ?? randomInt(0, 1_000_000).toString().padStart(pinLength, "0");
  await getDatabase().query(
    "INSERT INTO admin_secrets (secret_name, secret_value) VALUES ($1, $2) ON CONFLICT(secret_name) DO NOTHING",
    ["admin_pin", initialPin],
  );
  const pin = await getStoredSecret("admin_pin");
  if (!pin || !/^\d{6}$/.test(pin))
    throw new Error("Não foi possível inicializar o PIN do painel.");
  if (!legacyPin && !configuredPin)
    console.info("[Verdemar] PIN inicial do painel salvo no banco.");
  return pin;
}

async function getSessionSecret(): Promise<string> {
  const storedSecret = await getStoredSecret("admin_session_secret");
  if (storedSecret !== undefined) return storedSecret;

  const configuredSecret = process.env.VERDEMAR_ADMIN_SESSION_SECRET?.trim();
  if (configuredSecret && configuredSecret.length < 32) {
    throw new Error("VERDEMAR_ADMIN_SESSION_SECRET precisa conter ao menos 32 caracteres.");
  }
  const legacySecret = readSecret(adminDataPath("admin-session-secret.txt"), /^[a-f0-9]{64}$/);
  const secret = legacySecret ?? configuredSecret ?? randomBytes(32).toString("hex");
  await getDatabase().query(
    "INSERT INTO admin_secrets (secret_name, secret_value) VALUES ($1, $2) ON CONFLICT(secret_name) DO NOTHING",
    ["admin_session_secret", secret],
  );
  const persistedSecret = await getStoredSecret("admin_session_secret");
  if (!persistedSecret) throw new Error("Não foi possível inicializar a sessão do painel.");
  return persistedSecret;
}

async function sessionConfig() {
  return {
    name: "verdemar-admin",
    password: await getSessionSecret(),
    maxAge: 60 * 60 * 24 * 7,
    cookie: {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax" as const,
      path: "/",
    },
  };
}

function matchesPin(candidate: string, expected: string): boolean {
  const candidateHash = createHash("sha256").update(candidate).digest();
  const expectedHash = createHash("sha256").update(expected).digest();
  return timingSafeEqual(candidateHash, expectedHash);
}

export async function ensureAdminPin(): Promise<void> {
  await getAdminPin();
}

export async function authenticateAdminPin(
  pin: string,
  clientAddress: string,
): Promise<{ ok: true } | { ok: false; locked: boolean }> {
  const now = Date.now();
  let attempt = loginAttempts.get(clientAddress);

  if (!attempt || now - attempt.startedAt >= attemptWindowMs) {
    attempt = { count: 0, startedAt: now, blockedUntil: 0 };
  }

  if (matchesPin(pin, await getAdminPin())) {
    loginAttempts.delete(clientAddress);
    return { ok: true };
  }

  if (attempt.blockedUntil > now) {
    return { ok: false, locked: true };
  }

  attempt.count += 1;
  if (attempt.count >= maximumAttempts) attempt.blockedUntil = now + lockoutMs;
  loginAttempts.set(clientAddress, attempt);

  if (loginAttempts.size > 500) {
    for (const [address, entry] of loginAttempts) {
      if (entry.blockedUntil <= now && now - entry.startedAt >= attemptWindowMs) {
        loginAttempts.delete(address);
      }
    }
  }

  return { ok: false, locked: attempt.blockedUntil > now };
}

export async function getAdminSession(): Promise<boolean> {
  await ensureAdminPin();
  const session = await getSession<AdminSession>(await sessionConfig());
  return session.data.authenticated === true;
}

export async function startAdminSession(): Promise<void> {
  await updateSession<AdminSession>(await sessionConfig(), { authenticated: true });
}

export async function endAdminSession(): Promise<void> {
  await clearSession(await sessionConfig());
}

export async function assertAdminSession(): Promise<void> {
  if (!(await getAdminSession())) throw new Error("A sessão do painel não foi autorizada.");
}

export async function changeAdminPin(currentPin: string, nextPin: string): Promise<boolean> {
  if (!matchesPin(currentPin, await getAdminPin())) return false;
  await saveStoredSecret("admin_pin", nextPin);
  return true;
}
