import Database from "better-sqlite3";
import path from "path";
import fs from "fs";
import type {
  Folder,
  OneTimeLink,
  ExpireTime,
  ApiKeyRow,
  FileRecord,
  CountRow,
  SumRow,
  OAuthToken,
  BackupRow
} from "./types";

export * from "./types";

declare global {
  var __db: Database.Database | undefined;
}

export const DB_PATH = path.join(process.cwd(), "data", "app.db");

const dataDir = path.dirname(DB_PATH);
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

let db: Database.Database;
if (globalThis.__db) {
  db = globalThis.__db;
} else {
  db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  globalThis.__db = db;
}

interface BrowserUpload {
  id: string;
  path: string;
  extension: string;
  size: number;
  previous_id: string | null;
}

db.exec(`
	CREATE TABLE IF NOT EXISTS folders (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		path TEXT UNIQUE NOT NULL,
		created_at INTEGER DEFAULT (strftime('%s', 'now'))
	);

	CREATE TABLE IF NOT EXISTS one_time_links (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		token TEXT UNIQUE NOT NULL,
		upload_path TEXT NOT NULL,
		expires_at INTEGER NOT NULL,
		max_uploads INTEGER DEFAULT 1,
		used_count INTEGER DEFAULT 0,
		created_at INTEGER DEFAULT (strftime('%s', 'now'))
	);

	CREATE TABLE IF NOT EXISTS expire_times (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		object_key TEXT NOT NULL,
		timestamp INTEGER NOT NULL
	);

	CREATE TABLE IF NOT EXISTS api_keys (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		name TEXT NOT NULL,
		key TEXT UNIQUE NOT NULL,
		permissions TEXT NOT NULL,
		scoped_paths TEXT NOT NULL,
		created_at INTEGER DEFAULT (strftime('%s', 'now')),
		last_used_at INTEGER,
		is_active INTEGER DEFAULT 1
	);

	CREATE INDEX IF NOT EXISTS idx_folders_path ON folders (path);
	CREATE INDEX IF NOT EXISTS idx_one_time_links_token ON one_time_links (token);
	CREATE INDEX IF NOT EXISTS idx_one_time_links_expires_at ON one_time_links (expires_at);
	CREATE INDEX IF NOT EXISTS idx_expire_times_object_key ON expire_times (object_key);
	CREATE INDEX IF NOT EXISTS idx_expire_times_timestamp ON expire_times (timestamp);
	CREATE INDEX IF NOT EXISTS idx_api_keys_key ON api_keys (key);
	CREATE INDEX IF NOT EXISTS idx_api_keys_is_active ON api_keys (is_active);

	CREATE TABLE IF NOT EXISTS files (
		id TEXT PRIMARY KEY,
		path TEXT UNIQUE NOT NULL,
		extension TEXT NOT NULL DEFAULT '',
		size INTEGER NOT NULL DEFAULT 0,
		content_type TEXT NOT NULL DEFAULT '',
		created_at INTEGER DEFAULT (strftime('%s', 'now'))
	);

	CREATE INDEX IF NOT EXISTS idx_files_path ON files (path);

	CREATE TABLE IF NOT EXISTS browser_uploads (
		id TEXT PRIMARY KEY,
		path TEXT NOT NULL,
		extension TEXT NOT NULL,
		size INTEGER NOT NULL,
		previous_id TEXT,
		expires_at INTEGER NOT NULL
	);

	CREATE TABLE IF NOT EXISTS oauth_tokens (
		provider TEXT PRIMARY KEY,
		access_token TEXT NOT NULL,
		refresh_token TEXT,
		expires_at INTEGER,
		client_id TEXT,
		client_secret TEXT,
		redirect_uri TEXT,
		folder_id TEXT
	);

	CREATE TABLE IF NOT EXISTS backups (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		timestamp INTEGER NOT NULL,
		status TEXT NOT NULL,
		error_message TEXT,
		drive_file_id TEXT
	);
`);

try {
  db.exec("DROP TABLE IF EXISTS users");
} catch (_) {
  // ignore
}

// Adds is_private to databases created before the feature existed. Must run
// AFTER the CREATE TABLE block: on a fresh database the tables don't exist yet,
// and the failure would be swallowed below, leaving the column missing entirely.
try {
  db.exec("ALTER TABLE folders ADD COLUMN is_private INTEGER DEFAULT NULL;");
} catch (_) {
  // column already exists
}
try {
  db.exec("ALTER TABLE files ADD COLUMN is_private INTEGER DEFAULT NULL;");
} catch (_) {
  // column already exists
}

export { db };

export interface Statements {
  getOAuthToken: Database.Statement<[string], OAuthToken | undefined>;
  setOAuthToken: Database.Statement<
    [
      string,
      string,
      string | null,
      number | null,
      string | null,
      string | null,
      string | null,
      string | null
    ],
    void
  >;
  deleteOAuthToken: Database.Statement<[string], void>;
  createBackup: Database.Statement<[number, string, string | null, string | null], void>;
  getLastBackup: Database.Statement<[], BackupRow | undefined>;
  getBackups: Database.Statement<[], BackupRow>;

  createFolder: Database.Statement<[string], void>;
  deleteFolder: Database.Statement<[string], void>;
  getFoldersByPrefix: Database.Statement<[string], Folder>;
  getAllFolders: Database.Statement<[], Folder>;
  folderExists: Database.Statement<[string], CountRow>;
  getFolderByPath: Database.Statement<[string], Folder | undefined>;
  updateFolderPrivate: Database.Statement<[number | null, string], void>;

  createOneTimeLink: Database.Statement<[string, string, number, number], void>;
  getOneTimeLink: Database.Statement<[string], OneTimeLink | undefined>;
  incrementUploadCount: Database.Statement<[string], void>;
  deleteOneTimeLink: Database.Statement<[string], void>;
  deleteExpiredOneTimeLinks: Database.Statement<[], void>;
  getAllOneTimeLinks: Database.Statement<[], OneTimeLink>;

  createExpireTime: Database.Statement<[string, number], void>;
  getExpireTime: Database.Statement<[string], ExpireTime | undefined>;
  deleteExpireTime: Database.Statement<[string], void>;
  deleteExpiredEntries: Database.Statement<[number], void>;

  createApiKey: Database.Statement<[string, string, string, string], void>;
  getApiKey: Database.Statement<[string], ApiKeyRow | undefined>;
  getAllApiKeys: Database.Statement<[], ApiKeyRow>;
  updateApiKeyLastUsed: Database.Statement<[number], void>;
  deactivateApiKey: Database.Statement<[number], void>;
  deleteApiKey: Database.Statement<[number], void>;

  createBrowserUpload: Database.Statement<[string, string, string, number, string | null], void>;
  getBrowserUpload: Database.Statement<[string], BrowserUpload | undefined>;
  deleteBrowserUpload: Database.Statement<[string], void>;
  replaceFileById: Database.Statement<[string, string, number, string, string], void>;

  createFile: Database.Statement<[string, string, string, number, string], void>;
  getFileByPath: Database.Statement<[string], FileRecord | undefined>;
  getFileById: Database.Statement<[string], FileRecord | undefined>;
  deleteFileByPath: Database.Statement<[string], void>;
  deleteFileById: Database.Statement<[string], void>;
  moveFile: Database.Statement<[string, string], void>;
  moveFolderPath: Database.Statement<[string, string], void>;
  moveFilesInFolder: Database.Statement<[string, string, string], void>;
  getFilesInFolder: Database.Statement<[string], FileRecord>;
  getAllFiles: Database.Statement<[], FileRecord>;
  getFolderSizeByPrefix: Database.Statement<[string], SumRow>;
  updateExpireTimeKey: Database.Statement<[string, string], void>;
  updateFileMetadataById: Database.Statement<[number, string, string], void>;
  updateFilePrivate: Database.Statement<[number | null, string], void>;
}

export const statements = {
  getOAuthToken: db.prepare<[string], OAuthToken>("SELECT * FROM oauth_tokens WHERE provider = ?"),
  setOAuthToken: db.prepare<
    [
      string,
      string,
      string | null,
      number | null,
      string | null,
      string | null,
      string | null,
      string | null
    ],
    void
  >(
    "INSERT OR REPLACE INTO oauth_tokens (provider, access_token, refresh_token, expires_at, client_id, client_secret, redirect_uri, folder_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ),
  deleteOAuthToken: db.prepare<[string], void>("DELETE FROM oauth_tokens WHERE provider = ?"),
  createBackup: db.prepare<[number, string, string | null, string | null], void>(
    "INSERT INTO backups (timestamp, status, error_message, drive_file_id) VALUES (?, ?, ?, ?)"
  ),
  getLastBackup: db.prepare<[], BackupRow>("SELECT * FROM backups ORDER BY timestamp DESC LIMIT 1"),
  getBackups: db.prepare<[], BackupRow>("SELECT * FROM backups ORDER BY timestamp DESC LIMIT 50"),

  createFolder: db.prepare<[string], void>("INSERT OR IGNORE INTO folders (path) VALUES (?)"),
  deleteFolder: db.prepare<[string], void>("DELETE FROM folders WHERE path = ?"),
  getFoldersByPrefix: db.prepare<[string], Folder>(
    "SELECT * FROM folders WHERE instr(path, ?) = 1 ORDER BY path"
  ),
  getAllFolders: db.prepare<[], Folder>("SELECT * FROM folders ORDER BY path"),
  folderExists: db.prepare<[string], CountRow>(
    "SELECT COUNT(*) as count FROM folders WHERE path = ?"
  ),
  getFolderByPath: db.prepare<[string], Folder>("SELECT * FROM folders WHERE path = ?"),
  updateFolderPrivate: db.prepare<[number | null, string], void>(
    "UPDATE folders SET is_private = ? WHERE path = ?"
  ),

  createOneTimeLink: db.prepare<[string, string, number, number], void>(
    "INSERT INTO one_time_links (token, upload_path, expires_at, max_uploads) VALUES (?, ?, ?, ?)"
  ),
  getOneTimeLink: db.prepare<[string], OneTimeLink>(
    "SELECT * FROM one_time_links WHERE token = ? AND expires_at > strftime('%s', 'now')"
  ),
  incrementUploadCount: db.prepare<[string], void>(
    "UPDATE one_time_links SET used_count = used_count + 1 WHERE token = ?"
  ),
  deleteOneTimeLink: db.prepare<[string], void>("DELETE FROM one_time_links WHERE token = ?"),
  deleteExpiredOneTimeLinks: db.prepare<[], void>(
    "DELETE FROM one_time_links WHERE expires_at <= strftime('%s', 'now')"
  ),
  getAllOneTimeLinks: db.prepare<[], OneTimeLink>(
    "SELECT * FROM one_time_links WHERE expires_at > strftime('%s', 'now') ORDER BY created_at DESC"
  ),

  createExpireTime: db.prepare<[string, number], void>(
    "INSERT INTO expire_times (object_key, timestamp) VALUES (?, ?)"
  ),
  getExpireTime: db.prepare<[string], ExpireTime>(
    "SELECT * FROM expire_times WHERE object_key = ?"
  ),
  deleteExpireTime: db.prepare<[string], void>("DELETE FROM expire_times WHERE object_key = ?"),
  deleteExpiredEntries: db.prepare<[number], void>("DELETE FROM expire_times WHERE timestamp <= ?"),

  createApiKey: db.prepare<[string, string, string, string], void>(
    "INSERT INTO api_keys (name, key, permissions, scoped_paths) VALUES (?, ?, ?, ?)"
  ),
  getApiKey: db.prepare<[string], ApiKeyRow>(
    "SELECT * FROM api_keys WHERE key = ? AND is_active = 1"
  ),
  getAllApiKeys: db.prepare<[], ApiKeyRow>(
    "SELECT * FROM api_keys WHERE is_active = 1 ORDER BY created_at DESC"
  ),
  updateApiKeyLastUsed: db.prepare<[number], void>(
    "UPDATE api_keys SET last_used_at = strftime('%s', 'now') WHERE id = ?"
  ),
  deactivateApiKey: db.prepare<[number], void>("UPDATE api_keys SET is_active = 0 WHERE id = ?"),
  deleteApiKey: db.prepare<[number], void>("DELETE FROM api_keys WHERE id = ?"),

  createBrowserUpload: db.prepare<[string, string, string, number, string | null], void>(
    "INSERT INTO browser_uploads (id, path, extension, size, previous_id, expires_at) VALUES (?, ?, ?, ?, ?, strftime('%s', 'now') + 7200)"
  ),
  getBrowserUpload: db.prepare<[string], BrowserUpload>(
    "SELECT * FROM browser_uploads WHERE id = ? AND expires_at > strftime('%s', 'now')"
  ),
  deleteBrowserUpload: db.prepare<[string], void>("DELETE FROM browser_uploads WHERE id = ?"),
  replaceFileById: db.prepare<[string, string, number, string, string], void>(
    "UPDATE files SET id = ?, extension = ?, size = ?, content_type = ?, created_at = strftime('%s', 'now') WHERE id = ?"
  ),

  createFile: db.prepare<[string, string, string, number, string], void>(
    "INSERT INTO files (id, path, extension, size, content_type) VALUES (?, ?, ?, ?, ?)"
  ),
  getFileByPath: db.prepare<[string], FileRecord>("SELECT * FROM files WHERE path = ?"),
  getFileById: db.prepare<[string], FileRecord>("SELECT * FROM files WHERE id = ?"),
  deleteFileByPath: db.prepare<[string], void>("DELETE FROM files WHERE path = ?"),
  deleteFileById: db.prepare<[string], void>("DELETE FROM files WHERE id = ?"),
  moveFile: db.prepare<[string, string], void>("UPDATE files SET path = ? WHERE path = ?"),
  moveFolderPath: db.prepare<[string, string], void>("UPDATE folders SET path = ? WHERE path = ?"),
  moveFilesInFolder: db.prepare<[string, string, string], void>(
    "UPDATE files SET path = ? || substr(path, length(?) + 1) WHERE instr(path, ?) = 1"
  ),
  getFilesInFolder: db.prepare<[string], FileRecord>(
    "SELECT * FROM files WHERE instr(path, ?) = 1 ORDER BY path"
  ),
  getAllFiles: db.prepare<[], FileRecord>("SELECT * FROM files ORDER BY path"),
  getFolderSizeByPrefix: db.prepare<[string], SumRow>(
    "SELECT COALESCE(SUM(size), 0) as size FROM files WHERE instr(path, ?) = 1"
  ),
  updateExpireTimeKey: db.prepare<[string, string], void>(
    "UPDATE expire_times SET object_key = ? WHERE object_key = ?"
  ),
  updateFileMetadataById: db.prepare<[number, string, string], void>(
    "UPDATE files SET size = ?, content_type = ? WHERE id = ?"
  ),
  updateFilePrivate: db.prepare<[number | null, string], void>(
    "UPDATE files SET is_private = ? WHERE path = ?"
  )
} satisfies Statements;

export function isPathPrivate(pathStr: string): boolean {
  // 1. Check file itself
  const file = statements.getFileByPath.get(pathStr);
  if (file && file.is_private !== null) {
    return file.is_private === 1;
  }

  // 2. Traversal of parent folders from deepest outward
  const parts = pathStr.split("/");
  for (let i = parts.length - 1; i > 0; i--) {
    const folderPath = parts.slice(0, i).join("/") + "/";
    const folder = statements.getFolderByPath.get(folderPath);
    if (folder && folder.is_private !== null) {
      return folder.is_private === 1;
    }
  }

  return false;
}
