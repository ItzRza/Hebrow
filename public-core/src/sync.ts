// Hebrow — cloud sync transport.
//
// PocketBase is the identity provider; the Render gateway brokers short-lived
// sync tokens and stores only end-to-end encrypted blobs. Both endpoints are
// public client configuration (never secrets) and are baked in so a fresh
// install can sign up and sync without editing a config file.

import type { EncryptedBlob } from "./types";

export const DEFAULT_POCKETBASE_URL = "https://cyan-bustard.pikapod.net";
export const DEFAULT_GATEWAY_URL = "https://hebrow-gateway.onrender.com";

const SESSION_KEY = "hebrow.sync.session.v1";
const DEVICE_KEY = "hebrow.sync.device.v1";

export interface SyncSession {
  email: string;
  userId: string;
  pbToken: string;
  gatewayToken: string;
  gatewayExpiresAt: number;
}

export interface SyncItem {
  record_id: string;
  device_id: string;
  device_name: string;
  kind: string;
  blob: EncryptedBlob;
  blob_version: number;
  size_bytes: number;
  client_updated_at: string;
  server_updated_at: string;
}

interface PocketBaseAuth {
  token: string;
  record: { id: string; email: string; verified: boolean };
}

interface GatewayAuthorize {
  token: string;
  token_type: string;
  expires_in: number;
  user: { id: string; email: string; verified: boolean };
}

interface SyncList {
  count: number;
  items: SyncItem[];
}

function apiErrorMessage(data: unknown, status: number): string {
  if (data && typeof data === "object") {
    const message = (data as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message;
  }
  return `Request failed (HTTP ${status})`;
}

async function requestJson<T>(
  url: string,
  init: RequestInit = {},
  timeoutMs = 45_000
): Promise<T> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const text = await response.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    if (!response.ok) {
      throw new Error(apiErrorMessage(data, response.status));
    }
    return data as T;
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error("The sync server took too long to respond. Try again.");
    }
    throw error;
  } finally {
    window.clearTimeout(timeout);
  }
}

export function getSyncSession(): SyncSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SyncSession>;
    if (
      typeof parsed.email !== "string" ||
      typeof parsed.userId !== "string" ||
      typeof parsed.pbToken !== "string" ||
      typeof parsed.gatewayToken !== "string" ||
      typeof parsed.gatewayExpiresAt !== "number"
    ) {
      return null;
    }
    return parsed as SyncSession;
  } catch {
    return null;
  }
}

function saveSession(session: SyncSession): void {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

export function clearSyncSession(): void {
  localStorage.removeItem(SESSION_KEY);
}

function randomDeviceId(): string {
  if (typeof crypto.randomUUID === "function") {
    return `web-${crypto.randomUUID().replace(/-/g, "")}`;
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return `web-${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export function getDeviceId(): string {
  let id = localStorage.getItem(DEVICE_KEY);
  if (!id) {
    id = randomDeviceId();
    localStorage.setItem(DEVICE_KEY, id);
  }
  return id;
}

function getDeviceName(): string {
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return "Hebrow Android";
  if (/Windows/i.test(ua)) return "Hebrow Windows";
  if (/Macintosh/i.test(ua)) return "Hebrow macOS";
  if (/Linux/i.test(ua)) return "Hebrow Linux";
  return "Hebrow device";
}

function getPlatform(): string {
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return "android";
  if (/Windows/i.test(ua)) return "windows";
  if (/Macintosh/i.test(ua)) return "macos";
  if (/Linux/i.test(ua)) return "linux";
  return "web";
}

async function pocketBaseLogin(email: string, password: string): Promise<PocketBaseAuth> {
  return requestJson<PocketBaseAuth>(
    `${DEFAULT_POCKETBASE_URL}/api/collections/users/auth-with-password`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ identity: email, password }),
    },
    30_000
  );
}

async function gatewayAuthorize(pbToken: string): Promise<GatewayAuthorize> {
  return requestJson<GatewayAuthorize>(
    `${DEFAULT_GATEWAY_URL}/api/authorize`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${pbToken}`,
        Accept: "application/json",
      },
    },
    60_000
  );
}

async function refreshGatewayToken(session: SyncSession): Promise<SyncSession> {
  if (Date.now() < session.gatewayExpiresAt - 30_000) return session;
  const authorized = await gatewayAuthorize(session.pbToken);
  session.gatewayToken = authorized.token;
  session.gatewayExpiresAt = Date.now() + authorized.expires_in * 1000;
  saveSession(session);
  return session;
}

async function gatewayRequest<T>(
  session: SyncSession,
  path: string,
  init: RequestInit = {},
  timeoutMs = 60_000
): Promise<T> {
  const current = await refreshGatewayToken(session);
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${current.gatewayToken}`);
  headers.set("Accept", "application/json");
  return requestJson<T>(`${DEFAULT_GATEWAY_URL}${path}`, { ...init, headers }, timeoutMs);
}

async function registerDevice(session: SyncSession): Promise<void> {
  await gatewayRequest(
    session,
    "/api/devices",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        device_id: getDeviceId(),
        device_name: getDeviceName(),
        platform: getPlatform(),
        app_version: "1.0.2",
      }),
    },
    20_000
  );
}

export async function signIn(email: string, password: string): Promise<SyncSession> {
  const auth = await pocketBaseLogin(email.trim(), password);
  const authorized = await gatewayAuthorize(auth.token);
  const session: SyncSession = {
    email: auth.record.email || email.trim(),
    userId: auth.record.id,
    pbToken: auth.token,
    gatewayToken: authorized.token,
    gatewayExpiresAt: Date.now() + authorized.expires_in * 1000,
  };
  saveSession(session);
  // Device metadata is best-effort; sync itself must still work if it fails.
  void registerDevice(session).catch(() => undefined);
  return session;
}

export async function signUp(email: string, password: string): Promise<SyncSession> {
  await requestJson(
    `${DEFAULT_POCKETBASE_URL}/api/collections/users/records`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: email.trim(),
        password,
        passwordConfirm: password,
        emailVisibility: true,
      }),
    },
    30_000
  );
  return signIn(email, password);
}

export function signOut(): void {
  clearSyncSession();
}

export async function uploadBlob(
  session: SyncSession,
  kind: "settings" | "bookmarks",
  blob: EncryptedBlob
): Promise<void> {
  await gatewayRequest(
    session,
    "/api/sync",
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        device_id: getDeviceId(),
        device_name: getDeviceName(),
        kind,
        platform: getPlatform(),
        app_version: "1.0.2",
        client_updated_at: new Date().toISOString(),
        blob,
      }),
    },
    60_000
  );
}

export async function downloadBlobs(
  session: SyncSession,
  kind: "settings" | "bookmarks"
): Promise<SyncItem[]> {
  const list = await gatewayRequest<SyncList>(
    session,
    `/api/sync?kind=${encodeURIComponent(kind)}`,
    { method: "GET" },
    60_000
  );
  return Array.isArray(list.items) ? list.items : [];
}

export function newestItem(items: SyncItem[]): SyncItem | null {
  if (items.length === 0) return null;
  return items.reduce((latest, item) =>
    item.client_updated_at > latest.client_updated_at ? item : latest
  );
}
