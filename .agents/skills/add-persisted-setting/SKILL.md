---
name: add-persisted-setting
description: Add a new persisted setting backed by SQLite. Use when adding a setting, a settings-page option, or a new SETTING_KEYS entry.
---

- **Add a new persisted setting** — add it to `SETTING_KEYS` **and** `SETTINGS_DEFAULTS` in `settingsStore.js`, then a setter action that writes through with `db.saveSetting(key, String(value))`. Write-through is per-setter, not automatic, and `resetToDefaults` + `hydrate` only cover keys that appear in both tables — `settingsStore.test.js` pins that they match. Schema changes: append a `MIGRATIONS` step in `db.rs` (never edit/reorder existing ones).
