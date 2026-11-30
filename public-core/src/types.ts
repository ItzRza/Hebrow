// Hebrow — shared frontend types (mirrors the Rust command payloads).

export interface TabInfo {
  label: string;
  url: string;
  title: string;
  sleeping: boolean;
  active: boolean;
  pinned: boolean;
}

export interface ContentBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AdblockStats {
  enabled: boolean;
  blocked_total: number;
  blocked_session: number;
}

export interface HistoryEntry {
  id: number;
  url: string;
  title: string;
  visited_at: number;
}

export interface Bookmark {
  id: number;
  url: string;
  title: string;
  folder: string | null;
  created_at: number;
}

export interface DownloadInfo {
  id: number;
  url: string;
  path: string;
  status: string;
  bytes: number;
  created_at: number;
}

export interface ScreenshotResult {
  path: string;
  width: number;
  height: number;
}

export interface AutostartStatus {
  enabled: boolean;
  method: string;
  app_path: string;
}

export interface EncryptedBlob {
  version: number;
  salt: string;
  nonce: string;
  ciphertext: string;
}
