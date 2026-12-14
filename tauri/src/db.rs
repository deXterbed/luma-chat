use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;

/// Serializable session metadata (matches the JS version's return shape).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Session {
    pub id: String,
    pub title: String,
    pub model: String,
    /// Attached project roots for Codebase mode — a JSON array in the DB, the
    /// first entry being the primary root. `None` means an ordinary chat
    /// session, which is what makes the mode derivable rather than stored.
    #[serde(rename = "projectRoots", default)]
    pub project_roots: Option<Vec<String>>,
    /// The chat's own web search toggle. `None` means the user never chose one
    /// here, so the pane falls back to its default (the setting, or the parent
    /// pane for a side chat).
    #[serde(rename = "webSearch", default)]
    pub web_search: Option<bool>,
    pub messages: Vec<Message>,
    #[serde(rename = "sideChats")]
    pub side_chats: Vec<SideChat>,
    #[serde(rename = "activeSideChatId")]
    pub active_side_chat_id: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Message {
    pub id: String,
    pub role: String,
    pub content: String,
    #[serde(default)]
    pub images: Vec<String>,
    #[serde(rename = "toolCalls", default)]
    pub tool_calls: Vec<serde_json::Value>,
    /// Text files attached to this message, contents inlined.
    #[serde(default)]
    pub files: Vec<MessageFile>,
    /// Live reasoning (`think: true`). Display-only: kept so a reloaded session
    /// can still show it, but never fed back into a request.
    #[serde(default)]
    pub thinking: String,
    #[serde(default)]
    pub position: i64,
    #[serde(rename = "isStreaming", default)]
    pub is_streaming: bool,
}

/// A text file the user attached to a message. The contents are stored inline
/// because they cannot be re-derived: a file picker never exposes a path, and
/// Ollama has no file channel, so the extracted text *is* the attachment.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MessageFile {
    pub name: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SideChat {
    pub id: String,
    pub model: String,
    pub messages: Vec<Message>,
    // Generated from the side chat's first message once its first answer lands
    // (see `set_side_chat_title`). None until then, so the pane header can say
    // "Side Chat" instead of showing an empty title.
    #[serde(default)]
    pub title: Option<String>,
    // The side chat this one was branched from, if any. None means its
    // context is the main session chat (the original/default behavior).
    #[serde(rename = "parentSideChatId", default)]
    pub parent_side_chat_id: Option<String>,
    /// Same meaning as `Session::web_search`, per side chat.
    #[serde(rename = "webSearch", default)]
    pub web_search: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionMessages {
    pub messages: Vec<Message>,
    #[serde(rename = "sideChats")]
    pub side_chats: Vec<SideChat>,
}

/// Legacy data-dir resolution (matches the old Electron app location).
/// Used by `migrate_legacy_db()` to find an old `luma.db` to copy into the new
/// Tauri `app_data_dir()`, and by the smoke tests that read the real on-disk DB.
/// Production reads/writes via Tauri's `app_data_dir()` (see `lib.rs`), which is
/// correct on Windows where `HOME` is typically unset and this env-var probe
/// fell through to a relative `luma_data` dir.
fn dirs_next() -> String {
    if let Ok(home) = std::env::var("HOME") {
        #[cfg(target_os = "macos")]
        {
            format!("{}/Library/Application Support/Luma", home)
        }
        #[cfg(target_os = "linux")]
        {
            if let Ok(data) = std::env::var("XDG_CONFIG_HOME") {
                format!("{}/luma", data)
            } else {
                format!("{}/.config/luma", home)
            }
        }
        #[cfg(target_os = "windows")]
        {
            if let Ok(appdata) = std::env::var("APPDATA") {
                format!("{}/Luma", appdata)
            } else {
                format!("{}/AppData/Roaming/Luma", home)
            }
        }
    } else {
        "luma_data".to_string()
    }
}

/// One-time migration from the legacy `dirs_next()` DB location to Tauri's
/// `app_data_dir()`. Copies the old `luma.db` over the new one when the new one
/// is absent **or** empty (zero sessions), so existing chats survive the path
/// move. A new DB that already holds user sessions is never touched.
///
/// Best-effort: failures are swallowed so a migration hiccup never blocks app
/// launch. The legacy and new paths being identical (e.g. identifier change
/// that happens to resolve back) is a guarded no-op.
pub fn migrate_legacy_db(new_db_dir: &std::path::Path) {
    let new_path = new_db_dir.join("luma.db");
    let legacy_path = std::path::PathBuf::from(dirs_next()).join("luma.db");
    if legacy_path == new_path || !legacy_path.is_file() {
        return;
    }

    // Only migrate if the new DB has no user data to lose. A missing new DB is
    // trivially empty; an existing one is empty only if it has zero sessions.
    // If we can't open the new DB to count (locked / corrupt), treat it as
    // non-empty so we never risk clobbering real data.
    let new_is_empty = if !new_path.exists() {
        true
    } else {
        matches!(count_sessions(&new_path), Ok(0))
    };
    if !new_is_empty {
        return;
    }

    // Drop any empty new DB + WAL/SHM sidecars so the copy lands clean.
    let _ = std::fs::remove_file(&new_path);
    let _ = std::fs::remove_file(new_db_dir.join("luma.db-wal"));
    let _ = std::fs::remove_file(new_db_dir.join("luma.db-shm"));
    let _ = std::fs::create_dir_all(new_db_dir);
    let _ = std::fs::copy(&legacy_path, &new_path);
}

/// Counts rows in the `sessions` table; returns 0 if the DB/table doesn't exist.
fn count_sessions(path: &std::path::Path) -> rusqlite::Result<usize> {
    let conn = Connection::open(path)?;
    let table_exists: bool = conn.query_row(
        "SELECT count(*) > 0 FROM sqlite_master WHERE type='table' AND name='sessions'",
        [],
        |r| r.get(0),
    )?;
    if !table_exists {
        return Ok(0);
    }
    let n: i64 = conn.query_row("SELECT count(*) FROM sessions", [], |r| r.get(0))?;
    Ok(n as usize)
}

// Ordered schema migrations, gated by SQLite's built-in `PRAGMA user_version`
// (a plain integer stored in the DB file — no extra table needed). Each
// closure is the Nth migration (1-indexed); `run_migrations` only invokes the
// ones above the DB's current version, then advances the version, so a given
// migration's ALTER/UPDATE statements are attempted at most once per DB
// rather than re-attempted (and silently failing) on every app launch.
//
// Each step still wraps its SQL in `.ok()`: a DB upgraded from before this
// tracking existed may already have these columns from the old `.ok()`-swallowed
// approach, in which case `user_version` starts at 0 but the column exists —
// the ALTER fails harmlessly that one time, then the version advances and the
// statement is never attempted again.
const MIGRATIONS: &[fn(&Connection)] = &[
    |conn| {
        for table in &["messages", "side_chat_messages"] {
            conn.execute_batch(&format!(
                "ALTER TABLE {} ADD COLUMN tool_calls TEXT NOT NULL DEFAULT '[]'",
                table
            ))
            .ok();
        }
    },
    |conn| {
        conn.execute_batch("ALTER TABLE sessions ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0")
            .ok();
        conn.execute_batch("UPDATE sessions SET updated_at = created_at WHERE updated_at = 0")
            .ok();
    },
    |conn| {
        conn.execute_batch("ALTER TABLE side_chats ADD COLUMN parent_side_chat_id TEXT")
            .ok();
    },
    |conn| {
        conn.execute_batch("ALTER TABLE sessions ADD COLUMN project_roots TEXT")
            .ok();
    },
    // Reasoning text (`think: true`). Persisted so a restored session still
    // shows how an answer was reached — it is display-only either way, never
    // sent back to the model (see `getApiMessages`).
    |conn| {
        for table in &["messages", "side_chat_messages"] {
            conn.execute_batch(&format!(
                "ALTER TABLE {} ADD COLUMN thinking TEXT NOT NULL DEFAULT ''",
                table
            ))
            .ok();
        }
    },
    // Per-chat web search toggle (`sessions` and `side_chats`). NULL means the
    // chat has no choice recorded, so the pane falls back to its default; 0/1 is
    // an explicit choice. Kept in its own column (not settings) because it is
    // per chat and must survive a session reload.
    |conn| {
        for table in &["sessions", "side_chats"] {
            conn.execute_batch(&format!(
                "ALTER TABLE {} ADD COLUMN web_search INTEGER",
                table
            ))
            .ok();
        }
    },
    // Attached text files, as a JSON array of `{name, content}`. Stored inline
    // because a file picker never exposes a path: the extracted text is the
    // only copy there is, so losing it would lose the attachment.
    |conn| {
        for table in &["messages", "side_chat_messages"] {
            conn.execute_batch(&format!(
                "ALTER TABLE {} ADD COLUMN files TEXT NOT NULL DEFAULT '[]'",
                table
            ))
            .ok();
        }
    },
    // Generated side-chat titles. NULL = not named yet (the pane header falls
    // back to "Side Chat"), which is the state every existing row and every
    // brand-new tab is in until its first answer is titled.
    |conn| {
        conn.execute_batch("ALTER TABLE side_chats ADD COLUMN title TEXT")
            .ok();
    },
];

fn run_migrations(conn: &Connection) {
    let version: i64 = conn
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .unwrap_or(0);

    for (i, migration) in MIGRATIONS.iter().enumerate() {
        let step = (i + 1) as i64;
        if version < step {
            migration(conn);
            conn.pragma_update(None, "user_version", step).ok();
        }
    }
}

pub struct Database {
    conn: Mutex<Connection>,
}

impl Database {
    /// `dir` is the resolved app data directory (e.g. Tauri's `app_data_dir()`);
    /// `luma.db` is created inside it. Pass a dir the app has permission to write.
    pub fn new(dir: PathBuf) -> Self {
        std::fs::create_dir_all(&dir).ok();

        let mut path = dir;
        path.push("luma.db");
        let conn = Connection::open(&path).expect("Failed to open database");

        conn.pragma_update(None, "journal_mode", "WAL").ok();
        conn.pragma_update(None, "foreign_keys", "ON").ok();

        conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS sessions (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                model TEXT NOT NULL,
                created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
                updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
            );
            CREATE TABLE IF NOT EXISTS messages (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                role TEXT NOT NULL,
                content TEXT NOT NULL DEFAULT '',
                images TEXT NOT NULL DEFAULT '[]',
                files TEXT NOT NULL DEFAULT '[]',
                position INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS side_chats (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                model TEXT NOT NULL,
                is_active INTEGER NOT NULL DEFAULT 0,
                position INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS side_chat_messages (
                id TEXT PRIMARY KEY,
                side_chat_id TEXT NOT NULL REFERENCES side_chats(id) ON DELETE CASCADE,
                role TEXT NOT NULL,
                content TEXT NOT NULL DEFAULT '',
                images TEXT NOT NULL DEFAULT '[]',
                files TEXT NOT NULL DEFAULT '[]',
                position INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS custom_models (
                name TEXT PRIMARY KEY,
                created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
            );
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            ",
        )
        .expect("Failed to create tables");

        run_migrations(&conn);

        Database {
            conn: Mutex::new(conn),
        }
    }

    pub fn load_sessions(&self) -> Vec<Session> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare("SELECT id, title, model, project_roots, web_search, created_at, updated_at FROM sessions ORDER BY updated_at DESC")
            .unwrap();

        let sessions: Vec<Session> = stmt
            .query_map([], |row| {
                Ok(Session {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    model: row.get(2)?,
                    // A hand-edited or truncated value degrades to "no root"
                    // rather than failing the whole session list.
                    project_roots: row
                        .get::<_, Option<String>>(3)?
                        .and_then(|raw| serde_json::from_str(&raw).ok()),
                    web_search: row.get::<_, Option<i64>>(4)?.map(|v| v != 0),
                    messages: vec![],
                    side_chats: vec![],
                    active_side_chat_id: None,
                    created_at: row.get(5)?,
                    updated_at: row.get(6)?,
                })
            })
            .unwrap()
            .filter_map(|r| r.ok())
            .collect();

        sessions
            .into_iter()
            .map(|mut s| {
                // Load side chat stubs
                s.side_chats = load_side_chat_stubs(&conn, &s.id);

                // Active side chat
                if let Ok(active) = conn.query_row(
                    "SELECT id FROM side_chats WHERE session_id = ? AND is_active = 1",
                    params![s.id],
                    |row| row.get::<_, String>(0),
                ) {
                    s.active_side_chat_id = Some(active);
                }

                s
            })
            .collect()
    }

    pub fn load_session_messages(&self, session_id: &str) -> SessionMessages {
        let conn = self.conn.lock().unwrap();

        let mut stmt = conn
            .prepare("SELECT id, role, content, images, tool_calls, files, thinking, position FROM messages WHERE session_id = ? ORDER BY position")
            .unwrap();

        let messages: Vec<Message> = stmt
            .query_map(params![session_id], message_from_row)
            .unwrap()
            .filter_map(|r| r.ok())
            .collect();

        let side_chats: Vec<SideChat> = load_side_chat_stubs(&conn, session_id)
            .into_iter()
            .map(|mut sc| {
                let mut msg_stmt = conn
                    .prepare("SELECT id, role, content, images, tool_calls, files, thinking, position FROM side_chat_messages WHERE side_chat_id = ? ORDER BY position")
                    .unwrap();
                sc.messages = msg_stmt
                    .query_map(params![sc.id], message_from_row)
                    .unwrap()
                    .filter_map(|r| r.ok())
                    .collect();
                sc
            })
            .collect();

        SessionMessages {
            messages,
            side_chats,
        }
    }

    /// Full backup: every session with its messages and side chats (with
    /// their messages) populated. Built from the existing `load_sessions` /
    /// `load_session_messages` primitives rather than new SQL.
    pub fn export_all(&self) -> Vec<Session> {
        self.load_sessions()
            .into_iter()
            .map(|mut s| {
                let data = self.load_session_messages(&s.id);
                s.messages = data.messages;
                s.side_chats = data.side_chats;
                s
            })
            .collect()
    }

    /// Restores a backup produced by `export_all`. Upserts by id (existing
    /// sessions/messages/side chats with matching ids are overwritten to
    /// match the backup exactly, via the same upsert primitives used for
    /// normal saves) and preserves the original `created_at`/`updated_at`
    /// timestamps instead of stamping "now" on insert like `save_session`
    /// does.
    /// Returns the number of sessions imported.
    pub fn import_all(&self, sessions: &[Session]) -> usize {
        for s in sessions {
            {
                let conn = self.conn.lock().unwrap();
                // Roots merge rather than overwrite: a session already attached
                // on this machine keeps its own (real, existing) folders, while
                // one with no attachment adopts the backup's — which is the
                // cross-machine restore case, where those paths won't exist and
                // get marked missing instead of failing the import.
                conn.execute(
                    "INSERT INTO sessions (id, title, model, project_roots, web_search, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                     ON CONFLICT(id) DO UPDATE SET title = excluded.title, model = excluded.model, project_roots = COALESCE(sessions.project_roots, excluded.project_roots), web_search = COALESCE(excluded.web_search, sessions.web_search), created_at = excluded.created_at, updated_at = excluded.updated_at",
                    params![
                        s.id,
                        s.title,
                        s.model,
                        encode_roots(s.project_roots.as_deref()),
                        s.web_search.map(|v| v as i64),
                        s.created_at,
                        s.updated_at
                    ],
                )
                .ok();
            }
            self.save_messages(&s.id, &s.messages);
            for (i, sc) in s.side_chats.iter().enumerate() {
                self.upsert_side_chat(
                    &s.id,
                    &sc.id,
                    &sc.model,
                    i as i64,
                    sc.parent_side_chat_id.as_deref(),
                    sc.web_search,
                );
                // Restore the generated title too. The upsert deliberately
                // doesn't carry it (normal updates must not clobber it), so a
                // restore has to write it on its own.
                if let Some(title) = &sc.title {
                    self.set_side_chat_title(&sc.id, title);
                }
                self.save_side_chat_messages(&sc.id, &sc.messages);
            }
            self.set_active_side_chat(&s.id, s.active_side_chat_id.as_deref());
        }
        sessions.len()
    }

    /// Upserts a session's metadata. Deliberately leaves `updated_at` alone on
    /// an existing row: `load_sessions` orders by it, so bumping it here would
    /// move a chat to the top of the recent list just because its title was
    /// edited or regenerated. Activity is bumped only by
    /// `update_session_activity` (from `bumpSessionActivity`).
    pub fn save_session(&self, id: &str, title: &str, model: &str, web_search: Option<bool>) {
        let conn = self.conn.lock().unwrap();
        let now = chrono_now();
        conn.execute(
            "INSERT INTO sessions (id, title, model, web_search, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT(id) DO UPDATE SET title = excluded.title, model = excluded.model, web_search = COALESCE(excluded.web_search, sessions.web_search)",
            params![id, title, model, web_search.map(|v| v as i64), now, now],
        )
        .ok();
    }

    /// Persist the chat's own web search toggle. Deliberately separate from
    /// `save_session`: a title or model edit passes no value there, so it can't
    /// clobber this, and the toggle is written from exactly one place.
    fn set_web_search(&self, table: &str, id: &str, enabled: bool) {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            &format!("UPDATE {} SET web_search = ?1 WHERE id = ?2", table),
            params![enabled as i64, id],
        )
        .ok();
    }

    pub fn set_session_web_search(&self, id: &str, enabled: bool) {
        self.set_web_search("sessions", id, enabled);
    }

    pub fn set_side_chat_web_search(&self, id: &str, enabled: bool) {
        self.set_web_search("side_chats", id, enabled);
    }

    /// Generated side-chat titles. Deliberately separate from
    /// `upsert_side_chat` (which is called on creation and on model changes), so
    /// an upsert can never clobber a title that was just generated.
    pub fn set_side_chat_title(&self, id: &str, title: &str) {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE side_chats SET title = ?1 WHERE id = ?2",
            params![title, id],
        )
        .ok();
    }

    /// Deliberately separate from `save_session`: a title or model edit must
    /// never touch the attached roots, and `setProjectRoots` is called only from
    /// the attach/detach flow.
    pub fn set_project_roots(&self, id: &str, roots: &[String]) {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE sessions SET project_roots = ?1 WHERE id = ?2",
            params![encode_roots(Some(roots)), id],
        )
        .ok();
    }

    pub fn update_session_activity(&self, id: &str) {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE sessions SET updated_at = ?1 WHERE id = ?2",
            params![chrono_now(), id],
        )
        .ok();
    }

    pub fn save_messages(&self, session_id: &str, messages: &[Message]) {
        let mut conn = self.conn.lock().unwrap();
        sync_messages(&mut conn, "messages", "session_id", session_id, messages).ok();
    }

    pub fn delete_session(&self, id: &str) {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM sessions WHERE id = ?1", params![id])
            .ok();
    }

    pub fn upsert_side_chat(
        &self,
        session_id: &str,
        side_chat_id: &str,
        model: &str,
        position: i64,
        parent_side_chat_id: Option<&str>,
        web_search: Option<bool>,
    ) {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO side_chats (id, session_id, model, position, parent_side_chat_id, web_search) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT(id) DO UPDATE SET model = excluded.model, web_search = COALESCE(excluded.web_search, side_chats.web_search)",
            params![
                side_chat_id,
                session_id,
                model,
                position,
                parent_side_chat_id,
                web_search.map(|v| v as i64)
            ],
        )
        .ok();
    }

    pub fn save_side_chat_messages(&self, side_chat_id: &str, messages: &[Message]) {
        let mut conn = self.conn.lock().unwrap();
        sync_messages(
            &mut conn,
            "side_chat_messages",
            "side_chat_id",
            side_chat_id,
            messages,
        )
        .ok();
    }

    pub fn set_active_side_chat(&self, session_id: &str, side_chat_id: Option<&str>) {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE side_chats SET is_active = 0 WHERE session_id = ?1",
            params![session_id],
        )
        .ok();
        if let Some(scid) = side_chat_id {
            conn.execute(
                "UPDATE side_chats SET is_active = 1 WHERE id = ?1",
                params![scid],
            )
            .ok();
        }
    }

    pub fn delete_side_chat(&self, id: &str) {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM side_chats WHERE id = ?1", params![id])
            .ok();
    }

    pub fn load_custom_models(&self) -> Vec<String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare("SELECT name FROM custom_models ORDER BY created_at ASC")
            .unwrap();

        stmt.query_map([], |row| row.get::<_, String>(0))
            .unwrap()
            .filter_map(|r| r.ok())
            .collect()
    }

    pub fn add_custom_model(&self, name: &str) {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO custom_models (name, created_at) VALUES (?1, ?2) ON CONFLICT(name) DO NOTHING",
            params![name, chrono_now()],
        )
        .ok();
    }

    pub fn remove_custom_model(&self, name: &str) {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM custom_models WHERE name = ?1", params![name])
            .ok();
    }

    // ── Settings (key/value) ──
    //
    // Used by the frontend's settings page. Returns a flat map of
    // key → value strings — the renderer is responsible for parsing
    // and validating each well-known key.

    pub fn load_settings(&self) -> std::collections::HashMap<String, String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = match conn.prepare("SELECT key, value FROM settings") {
            Ok(s) => s,
            Err(_) => return std::collections::HashMap::new(),
        };
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .unwrap();
        rows.filter_map(|r| r.ok()).collect()
    }

    pub fn save_setting(&self, key: &str, value: &str) {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )
        .ok();
    }
}

/// One message row, in the column order both loaders select:
/// `id, role, content, images, tool_calls, files, thinking, position`.
///
/// A corrupt JSON column degrades to the empty value instead of failing the
/// row: the loaders `filter_map` away errors, so returning `Err` here would
/// silently drop a message that is still visible in the DB.
fn message_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Message> {
    let images: String = row.get(3)?;
    let tool_calls: String = row.get(4)?;
    let files: String = row.get(5)?;
    Ok(Message {
        id: row.get(0)?,
        role: row.get(1)?,
        content: row.get(2)?,
        images: serde_json::from_str(&images).unwrap_or_default(),
        tool_calls: serde_json::from_str(&tool_calls).unwrap_or_default(),
        files: serde_json::from_str(&files).unwrap_or_default(),
        thinking: row.get(6)?,
        position: row.get(7)?,
        is_streaming: false,
    })
}

/// A session's side chats in display order, without their messages — the shape
/// the sidebar needs at startup, and the outer half of the full load.
fn load_side_chat_stubs(conn: &Connection, session_id: &str) -> Vec<SideChat> {
    let mut stmt = conn
        .prepare(
            "SELECT id, model, title, parent_side_chat_id, web_search FROM side_chats WHERE session_id = ? ORDER BY position",
        )
        .unwrap();
    let rows = stmt
        .query_map(params![session_id], |row| {
            Ok(SideChat {
                id: row.get(0)?,
                model: row.get(1)?,
                messages: vec![],
                title: row.get(2)?,
                parent_side_chat_id: row.get(3)?,
                web_search: row.get::<_, Option<i64>>(4)?.map(|v| v != 0),
            })
        })
        .unwrap();
    rows.filter_map(|r| r.ok()).collect()
}

/// Sync `messages` (the full desired state for one chat) into `table` inside
/// a single transaction. Replaces the old DELETE-all + reinsert, which had
/// two problems: it was non-atomic (a crash between the DELETE and the last
/// INSERT could lose the whole conversation), and it rewrote every row —
/// including old base64 images — on every save.
///
/// Per message: an upsert whose `ON CONFLICT … DO UPDATE … WHERE` clause
/// only fires when the row's data actually differs, so unchanged rows are
/// never rewritten (no dirty pages, no image churn). Inline edits work
/// because message ids are stable UUIDs: same id → conflict → update.
/// After the upserts, rows whose ids are no longer in `messages` are
/// deleted — that covers truncate-after-edit and message deletion.
///
/// `table`/`fk_col` are compile-time literals from the two callers, never
/// user input, so the `format!` interpolation is not an injection surface.
fn sync_messages(
    conn: &mut Connection,
    table: &str,
    fk_col: &str,
    fk_value: &str,
    messages: &[Message],
) -> rusqlite::Result<()> {
    let tx = conn.transaction()?;
    {
        let mut upsert = tx.prepare(&format!(
            "INSERT INTO {table} (id, {fk_col}, role, content, images, tool_calls, files, thinking, position)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(id) DO UPDATE SET
                 role = excluded.role,
                 content = excluded.content,
                 images = excluded.images,
                 tool_calls = excluded.tool_calls,
                 files = excluded.files,
                 thinking = excluded.thinking,
                 position = excluded.position
             WHERE role IS NOT excluded.role
                OR content IS NOT excluded.content
                OR images IS NOT excluded.images
                OR tool_calls IS NOT excluded.tool_calls
                OR files IS NOT excluded.files
                OR thinking IS NOT excluded.thinking
                OR position IS NOT excluded.position"
        ))?;
        for (i, m) in messages.iter().enumerate() {
            upsert.execute(params![
                m.id,
                fk_value,
                m.role,
                m.content,
                serde_json::to_string(&m.images).unwrap_or_default(),
                serde_json::to_string(&m.tool_calls).unwrap_or_default(),
                serde_json::to_string(&m.files).unwrap_or_default(),
                m.thinking,
                i as i64,
            ])?;
        }
    }

    // Remove rows that are no longer part of the desired state. SQLite's
    // parameter limit (32766 since 3.32, far above any realistic chat) bounds
    // the NOT IN list; ?1 is the fk value, ids start at ?2.
    if messages.is_empty() {
        tx.execute(
            &format!("DELETE FROM {table} WHERE {fk_col} = ?1"),
            params![fk_value],
        )?;
    } else {
        let placeholders: Vec<String> =
            (0..messages.len()).map(|i| format!("?{}", i + 2)).collect();
        let sql = format!(
            "DELETE FROM {table} WHERE {fk_col} = ?1 AND id NOT IN ({})",
            placeholders.join(", ")
        );
        let mut args: Vec<&dyn rusqlite::ToSql> = Vec::with_capacity(messages.len() + 1);
        args.push(&fk_value);
        for m in messages {
            args.push(&m.id);
        }
        tx.execute(&sql, args.as_slice())?;
    }

    tx.commit()
}

fn chrono_now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

/// Roots are stored as a JSON array in one nullable TEXT column (the codebase
/// already JSON-encodes `images`/`tool_calls`). An empty list is stored as NULL,
/// so "no project attached" is a single representation the mode can key off.
fn encode_roots(roots: Option<&[String]>) -> Option<String> {
    match roots {
        Some(r) if !r.is_empty() => serde_json::to_string(r).ok(),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // ── sync_messages ──

    fn msg(id: &str, role: &str, content: &str) -> Message {
        Message {
            id: id.to_string(),
            role: role.to_string(),
            content: content.to_string(),
            images: vec![],
            tool_calls: vec![],
            files: vec![],
            thinking: String::new(),
            position: 0,
            is_streaming: false,
        }
    }

    fn messages_test_conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE messages (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL DEFAULT '',
                images TEXT NOT NULL DEFAULT '[]',
                tool_calls TEXT NOT NULL DEFAULT '[]',
                files TEXT NOT NULL DEFAULT '[]',
                thinking TEXT NOT NULL DEFAULT '',
                position INTEGER NOT NULL
            );",
        )
        .unwrap();
        conn
    }

    fn stored(conn: &Connection, session: &str) -> Vec<(String, String, i64)> {
        let mut stmt = conn
            .prepare(
                "SELECT id, content, position FROM messages WHERE session_id = ?1 ORDER BY position",
            )
            .unwrap();
        stmt.query_map(params![session], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap()
            .map(|r| r.unwrap())
            .collect()
    }

    #[test]
    fn sync_messages_persists_attached_files() {
        let mut conn = messages_test_conn();
        let mut m = msg("m1", "user", "summarise");
        m.files = vec![MessageFile {
            name: "notes.md".to_string(),
            content: "# Hi".to_string(),
        }];

        sync_messages(&mut conn, "messages", "session_id", "s1", &[m]).unwrap();

        let files: String = conn
            .query_row("SELECT files FROM messages WHERE id = 'm1'", [], |r| {
                r.get(0)
            })
            .unwrap();
        let parsed: Vec<MessageFile> = serde_json::from_str(&files).unwrap();
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].name, "notes.md");
        assert_eq!(parsed[0].content, "# Hi");
    }

    #[test]
    fn sync_messages_inserts_edits_and_truncates() {
        let mut conn = messages_test_conn();
        let initial = vec![
            msg("m1", "user", "question"),
            msg("m2", "assistant", "answer"),
            msg("m3", "user", "follow-up"),
            msg("m4", "assistant", "reply"),
        ];
        sync_messages(&mut conn, "messages", "session_id", "s1", &initial).unwrap();
        assert_eq!(stored(&conn, "s1").len(), 4);

        // Inline edit of m1 + truncate-after (the edit/resend flow): only the
        // first two messages survive, m1 with new content.
        let edited = vec![
            msg("m1", "user", "edited question"),
            msg("m2", "assistant", "answer"),
        ];
        sync_messages(&mut conn, "messages", "session_id", "s1", &edited).unwrap();
        assert_eq!(
            stored(&conn, "s1"),
            vec![
                ("m1".to_string(), "edited question".to_string(), 0),
                ("m2".to_string(), "answer".to_string(), 1),
            ]
        );
    }

    #[test]
    fn sync_messages_skips_unchanged_rows() {
        let mut conn = messages_test_conn();
        // Log every UPDATE that actually fires; the upsert's WHERE clause
        // must suppress no-op updates so unchanged rows are never rewritten.
        conn.execute_batch(
            "CREATE TABLE update_log (id TEXT);
             CREATE TRIGGER log_updates AFTER UPDATE ON messages
             BEGIN INSERT INTO update_log VALUES (new.id); END;",
        )
        .unwrap();

        let msgs = vec![msg("m1", "user", "hello"), msg("m2", "assistant", "hi")];
        sync_messages(&mut conn, "messages", "session_id", "s1", &msgs).unwrap();

        // Identical re-save: zero updates may fire.
        sync_messages(&mut conn, "messages", "session_id", "s1", &msgs).unwrap();
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM update_log", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 0, "identical re-save must not rewrite any row");

        // Edit one message: exactly that row updates.
        let edited = vec![
            msg("m1", "user", "hello EDITED"),
            msg("m2", "assistant", "hi"),
        ];
        sync_messages(&mut conn, "messages", "session_id", "s1", &edited).unwrap();
        let logged: Vec<String> = conn
            .prepare("SELECT id FROM update_log")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        assert_eq!(logged, vec!["m1".to_string()]);
    }

    /// Reasoning is persisted, so a restored session can still show how an
    /// answer was reached. It is display-only either way — never sent back to
    /// the model — but losing it on reload was the gap.
    #[test]
    fn sync_messages_persists_thinking() {
        let mut conn = messages_test_conn();
        let mut with_reasoning = msg("m1", "assistant", "answer");
        with_reasoning.thinking = "weighing two options".to_string();
        let other = msg("m2", "assistant", "no reasoning here");
        sync_messages(
            &mut conn,
            "messages",
            "session_id",
            "s1",
            &[with_reasoning.clone(), other],
        )
        .unwrap();

        {
            let mut stmt = conn
                .prepare("SELECT thinking FROM messages WHERE id = ?1")
                .unwrap();
            let stored: String = stmt.query_row(params!["m1"], |r| r.get(0)).unwrap();
            assert_eq!(stored, "weighing two options");

            // A message with none round-trips as the empty default, not NULL.
            let empty: String = stmt.query_row(params!["m2"], |r| r.get(0)).unwrap();
            assert_eq!(empty, "");
        }

        // And reasoning alone is enough to make the row worth rewriting.
        conn.execute_batch(
            "CREATE TABLE update_log (id TEXT);
             CREATE TRIGGER log_updates AFTER UPDATE ON messages
             BEGIN INSERT INTO update_log VALUES (new.id); END;",
        )
        .unwrap();
        let mut grown = with_reasoning;
        grown.thinking = "weighing two options, at length".to_string();
        sync_messages(
            &mut conn,
            "messages",
            "session_id",
            "s1",
            &[grown, msg("m2", "assistant", "no reasoning here")],
        )
        .unwrap();
        let logged: Vec<String> = conn
            .prepare("SELECT id FROM update_log")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        assert_eq!(logged, vec!["m1".to_string()]);
    }

    #[test]
    fn sync_messages_scopes_deletes_to_one_chat() {
        let mut conn = messages_test_conn();
        sync_messages(
            &mut conn,
            "messages",
            "session_id",
            "s1",
            &[msg("a", "user", "x")],
        )
        .unwrap();
        sync_messages(
            &mut conn,
            "messages",
            "session_id",
            "s2",
            &[msg("b", "user", "y")],
        )
        .unwrap();

        // Clearing s1 (empty desired state) must not touch s2's rows.
        sync_messages(&mut conn, "messages", "session_id", "s1", &[]).unwrap();
        assert!(stored(&conn, "s1").is_empty());
        assert_eq!(stored(&conn, "s2").len(), 1);
    }

    #[test]
    fn test_migrations_apply_once_and_track_version() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE messages (id TEXT PRIMARY KEY);
             CREATE TABLE side_chat_messages (id TEXT PRIMARY KEY);
             CREATE TABLE sessions (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL);
             CREATE TABLE side_chats (id TEXT PRIMARY KEY);",
        )
        .unwrap();

        run_migrations(&conn);
        let version: i64 = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, MIGRATIONS.len() as i64);

        // Columns from every migration step should now exist.
        conn.execute_batch("SELECT tool_calls FROM messages")
            .unwrap();
        conn.execute_batch("SELECT updated_at FROM sessions")
            .unwrap();
        conn.execute_batch("SELECT project_roots FROM sessions")
            .unwrap();
        conn.execute_batch("SELECT parent_side_chat_id FROM side_chats")
            .unwrap();
        conn.execute_batch("SELECT title FROM side_chats").unwrap();

        // Re-running must be a no-op: dropping the column would make a
        // re-attempted ALTER TABLE crash this test (it isn't wrapped in
        // `.ok()` here on purpose, to prove the second run never touches it).
        conn.execute_batch("ALTER TABLE side_chats DROP COLUMN parent_side_chat_id")
            .unwrap();
        run_migrations(&conn);
        let result = conn.execute_batch("SELECT parent_side_chat_id FROM side_chats");
        assert!(
            result.is_err(),
            "second run_migrations() call re-applied a migration that was already marked done"
        );
    }

    /// The smoke tests read whichever legacy DB happens to exist on the machine.
    /// Clean checkouts and CI have none, so they skip rather than fail: `cargo test`
    /// is part of `npm run check`. Checks the file first because `Database::new`
    /// would otherwise create an empty one.
    fn legacy_db_if_present(dir: PathBuf) -> Option<Database> {
        if !dir.join("luma.db").is_file() {
            eprintln!(
                "skipping: no legacy DB at {}",
                dir.join("luma.db").display()
            );
            return None;
        }
        Some(Database::new(dir))
    }

    #[test]
    fn legacy_db_probe_skips_a_missing_database() {
        let dir = std::env::temp_dir().join(format!("luma_legacy_probe_{}", std::process::id()));
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();

        assert!(
            legacy_db_if_present(dir.clone()).is_none(),
            "a directory without luma.db must skip, not open a fresh database"
        );

        std::fs::File::create(dir.join("luma.db")).unwrap();
        assert!(
            legacy_db_if_present(dir.clone()).is_some(),
            "an existing luma.db must still be probed"
        );

        std::fs::remove_dir_all(&dir).ok();
    }

    /// A new smoke test that opens the legacy DB directly would fail on a clean
    /// machine and take `npm run check` with it, so every read has to go through
    /// `legacy_db_if_present`. Pin that with a source scan.
    #[test]
    fn legacy_db_is_only_read_through_the_probe() {
        let needle = concat!("dirs_next", "()");
        let offenders: Vec<&str> = include_str!("db.rs")
            .lines()
            .filter(|line| line.contains(needle) && !line.trim_start().starts_with("//"))
            .filter(|line| {
                !line.contains("fn dirs_next")
                    && !line.contains("legacy_db_if_present(")
                    && !line.contains("join(\"luma.db\")")
            })
            .map(|line| line.trim())
            .collect();
        assert!(
            offenders.is_empty(),
            "read the legacy DB through legacy_db_if_present(), not directly: {:?}",
            offenders
        );
    }

    #[test]
    fn test_session_serialization() {
        let Some(db) = legacy_db_if_present(PathBuf::from(dirs_next())) else {
            return;
        };
        let sessions = db.load_sessions();

        let json = serde_json::to_string_pretty(&sessions[0]).unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&json).unwrap();

        // Verify camelCase keys that the JS frontend expects
        assert!(
            parsed.get("sideChats").is_some(),
            "Session missing 'sideChats' key"
        );
        assert!(
            parsed.get("activeSideChatId").is_some() || parsed.get("activeSideChatId").is_some(),
            "Session missing 'activeSideChatId' key"
        );

        eprintln!("Session serialization test passed:");
        eprintln!("{}", &json[..json.len().min(300)]);
    }

    #[test]
    fn test_load_sessions_from_existing_db() {
        let Some(db) = legacy_db_if_present(PathBuf::from(dirs_next())) else {
            return;
        };
        let sessions = db.load_sessions();
        eprintln!("Found {} sessions", sessions.len());
        for s in &sessions {
            eprintln!("  Session: id={} title={}", s.id, s.title);
            let msgs = db.load_session_messages(&s.id);
            eprintln!(
                "    messages: {}, side_chats: {}",
                msgs.messages.len(),
                msgs.side_chats.len()
            );
        }
        assert!(
            !sessions.is_empty(),
            "Should have loaded sessions from existing DB"
        );
    }

    #[test]
    fn test_serialization_matches_frontend() {
        let Some(db) = legacy_db_if_present(PathBuf::from(dirs_next())) else {
            return;
        };
        let sessions = db.load_sessions();
        let msgs = db.load_session_messages(&sessions[0].id);

        let json = serde_json::to_string_pretty(&msgs).unwrap();

        // Verify the keys match what the JS frontend expects
        let parsed: serde_json::Value = serde_json::from_str(&json).unwrap();

        // Top-level keys
        assert!(parsed.get("messages").is_some(), "Missing 'messages' key");
        assert!(parsed.get("sideChats").is_some(), "Missing 'sideChats' key");

        // Message keys
        if let Some(msg) = parsed["messages"][0].as_object() {
            for key in &[
                "id",
                "role",
                "content",
                "images",
                "toolCalls",
                "files",
                "position",
                "isStreaming",
            ] {
                assert!(msg.contains_key(*key), "Message missing key: {}", key);
            }
        }

        // SideChat keys
        if let Some(sc) = parsed["sideChats"][0].as_object() {
            for key in &["id", "model", "messages"] {
                assert!(sc.contains_key(*key), "SideChat missing key: {}", key);
            }
        }

        eprintln!("Serialization test passed. Full output (truncated):");
        eprintln!("{}", &json[..json.len().min(500)]);
    }

    // ── export_all / import_all ──

    #[test]
    fn export_import_round_trip_preserves_data() {
        let dir1 = std::env::temp_dir().join(format!("luma_export_test_{}", std::process::id()));
        let db1 = Database::new(dir1.clone());

        db1.save_session("s1", "Title", "llama3", Some(true));
        db1.save_messages(
            "s1",
            &[msg("m1", "user", "hi"), msg("m2", "assistant", "hello")],
        );
        db1.upsert_side_chat("s1", "sc1", "llama3", 0, None, Some(false));
        db1.save_side_chat_messages("sc1", &[msg("sm1", "user", "side question")]);
        db1.set_active_side_chat("s1", Some("sc1"));

        let exported = db1.export_all();
        assert_eq!(exported.len(), 1);
        assert_eq!(exported[0].messages.len(), 2);
        assert_eq!(exported[0].side_chats.len(), 1);
        assert_eq!(exported[0].side_chats[0].messages.len(), 1);
        assert_eq!(exported[0].active_side_chat_id.as_deref(), Some("sc1"));
        assert_eq!(exported[0].web_search, Some(true));
        assert_eq!(exported[0].side_chats[0].web_search, Some(false));

        // Import into a fresh, separate DB (simulates restoring on another machine).
        let dir2 = std::env::temp_dir().join(format!("luma_import_test_{}", std::process::id()));
        let db2 = Database::new(dir2.clone());
        let count = db2.import_all(&exported);
        assert_eq!(count, 1);

        let sessions2 = db2.load_sessions();
        assert_eq!(sessions2.len(), 1);
        assert_eq!(sessions2[0].id, "s1");
        assert_eq!(sessions2[0].title, "Title");
        assert_eq!(sessions2[0].created_at, exported[0].created_at);
        assert_eq!(sessions2[0].active_side_chat_id.as_deref(), Some("sc1"));
        assert_eq!(sessions2[0].web_search, Some(true));
        assert_eq!(sessions2[0].side_chats[0].web_search, Some(false));

        let msgs2 = db2.load_session_messages("s1");
        assert_eq!(msgs2.messages.len(), 2);
        assert_eq!(msgs2.side_chats.len(), 1);
        assert_eq!(msgs2.side_chats[0].messages.len(), 1);
        assert_eq!(msgs2.side_chats[0].messages[0].content, "side question");

        std::fs::remove_dir_all(&dir1).ok();
        std::fs::remove_dir_all(&dir2).ok();
    }

    // A rename is metadata, not activity. `load_sessions` orders by
    // `updated_at`, so bumping it here would move the chat to the top of the
    // sidebar just because its title was edited or regenerated — a change that
    // would only show up after a restart, since the in-memory list isn't
    // re-sorted. Only `update_session_activity` may bump it.
    #[test]
    fn save_session_keeps_updated_at_on_rename() {
        let dir = std::env::temp_dir().join(format!("luma_rename_test_{}", std::process::id()));
        let db = Database::new(dir.clone());

        db.save_session("s1", "First title", "llama3", None);
        let before = db.load_sessions()[0].updated_at;
        // Widen the window so an accidental `updated_at = now` is visible.
        std::thread::sleep(std::time::Duration::from_millis(5));

        db.save_session("s1", "Second title", "llama3", None);
        let after = db.load_sessions()[0].clone();

        assert_eq!(after.title, "Second title");
        assert_eq!(after.updated_at, before);

        std::fs::remove_dir_all(&dir).ok();
    }

    // Side-chat titles are written by their own command, not by
    // `upsert_side_chat`, and have to survive every load path plus a backup
    // round-trip — the point of persisting them is that the pane header still
    // shows the name after a restart.
    #[test]
    fn side_chat_title_round_trips_and_survives_upsert() {
        let dir = std::env::temp_dir().join(format!("luma_side_title_test_{}", std::process::id()));
        let db = Database::new(dir.clone());

        db.save_session("s1", "Main", "llama3", None);
        db.upsert_side_chat("s1", "sc1", "llama3", 0, None, None);
        db.set_side_chat_title("sc1", "First Side Title");

        // Both the startup stubs and the full session load carry it.
        let stubs = db.load_sessions();
        assert_eq!(
            stubs[0].side_chats[0].title.as_deref(),
            Some("First Side Title")
        );
        let data = db.load_session_messages("s1");
        assert_eq!(
            data.side_chats[0].title.as_deref(),
            Some("First Side Title")
        );

        // A model/web-search upsert (the paths that call `upsert_side_chat`)
        // must not clobber it.
        db.upsert_side_chat("s1", "sc1", "llama3:70b", 0, None, Some(true));
        assert_eq!(
            db.load_session_messages("s1").side_chats[0]
                .title
                .as_deref(),
            Some("First Side Title")
        );

        // Backup round-trip.
        let exported = db.export_all();
        let dir2 = std::env::temp_dir().join(format!(
            "luma_side_title_import_test_{}",
            std::process::id()
        ));
        let db2 = Database::new(dir2.clone());
        db2.import_all(&exported);
        assert_eq!(
            db2.load_session_messages("s1").side_chats[0]
                .title
                .as_deref(),
            Some("First Side Title")
        );

        std::fs::remove_dir_all(&dir).ok();
        std::fs::remove_dir_all(&dir2).ok();
    }

    // Both message loaders (session messages, side-chat messages) read the same
    // columns in the same order; these two pin that contract.
    #[test]
    fn side_chat_messages_round_trip_json_columns() {
        let dir =
            std::env::temp_dir().join(format!("luma_message_columns_test_{}", std::process::id()));
        let db = Database::new(dir.clone());
        db.save_session("s1", "Main", "m", None);
        db.upsert_side_chat("s1", "sc1", "m", 0, None, None);

        let mut m = msg("scm1", "assistant", "hi");
        m.images = vec!["data:image/png;base64,AAA".to_string()];
        m.thinking = "why".to_string();
        m.position = 3;
        let mut m2 = msg("scm2", "user", "again");
        m2.position = 9;
        db.save_side_chat_messages("sc1", &[m, m2]);

        let loaded = db.load_session_messages("s1");
        let messages = &loaded.side_chats[0].messages;
        assert_eq!(messages[0].images, vec!["data:image/png;base64,AAA"]);
        assert_eq!(messages[0].thinking, "why");
        assert!(!messages[0].is_streaming);
        // `sync_messages` derives `position` from array order; the field on the
        // struct is not what gets stored.
        assert_eq!(
            messages.iter().map(|m| m.position).collect::<Vec<_>>(),
            [0, 1]
        );

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_corrupt_json_column_degrades_to_empty_instead_of_dropping_the_row() {
        let dir =
            std::env::temp_dir().join(format!("luma_message_corrupt_test_{}", std::process::id()));
        let db = Database::new(dir.clone());
        db.save_session("s1", "Main", "m", None);
        db.upsert_side_chat("s1", "sc1", "m", 0, None, None);
        db.conn
            .lock()
            .unwrap()
            .execute(
                "INSERT INTO side_chat_messages (id, side_chat_id, role, content, images, tool_calls, files, thinking, position)
                 VALUES ('m1','sc1','assistant','hi','not json','not json','not json','',0)",
                [],
            )
            .unwrap();

        let loaded = db.load_session_messages("s1");
        let messages = &loaded.side_chats[0].messages;
        assert_eq!(messages.len(), 1, "a bad column must not drop the message");
        assert!(messages[0].images.is_empty());
        assert!(messages[0].tool_calls.is_empty());
        assert!(messages[0].files.is_empty());

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn side_chat_stubs_keep_their_order_and_parent_link() {
        let dir = std::env::temp_dir().join(format!("luma_side_stubs_test_{}", std::process::id()));
        let db = Database::new(dir.clone());
        db.save_session("s1", "Main", "m", None);
        db.upsert_side_chat("s1", "a", "m", 0, None, None);
        db.upsert_side_chat("s1", "b", "m", 1, Some("a"), Some(true));

        // Startup uses the stubs; opening the session uses the loaded list.
        let stubs = db.load_sessions()[0].side_chats.clone();
        let loaded = db.load_session_messages("s1").side_chats;
        for list in [stubs, loaded] {
            assert_eq!(
                list.iter().map(|sc| sc.id.as_str()).collect::<Vec<_>>(),
                ["a", "b"]
            );
            assert_eq!(list[1].parent_side_chat_id.as_deref(), Some("a"));
            assert_eq!(list[1].web_search, Some(true));
        }

        std::fs::remove_dir_all(&dir).ok();
    }
}
