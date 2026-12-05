import { DatabaseSync, type StatementSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Thin wrapper around node:sqlite (no native dependency, ships with Node ≥ 22.13).
 * Migrations are append-only; the index of the last applied migration is stored in user_version.
 */
export const MIGRATIONS: string[] = [
  /* 1: core schema */ `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    is_admin INTEGER NOT NULL DEFAULT 0,
    disabled INTEGER NOT NULL DEFAULT 0,
    capabilities TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
  );
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE INDEX sessions_user ON sessions(user_id);
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE vaults (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    owner_id TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE vault_members (
    vault_id TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('editor', 'viewer')),
    added_at TEXT NOT NULL,
    PRIMARY KEY (vault_id, user_id)
  );
  CREATE INDEX vault_members_user ON vault_members(user_id);
  CREATE TABLE files (
    id TEXT PRIMARY KEY,
    vault_id TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    UNIQUE (vault_id, path)
  );
  CREATE TABLE ydocs (
    name TEXT PRIMARY KEY,
    state BLOB NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE file_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    vault_id TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE,
    file_id TEXT NOT NULL,
    path TEXT NOT NULL,
    content TEXT NOT NULL,
    author TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX file_versions_file ON file_versions(file_id, created_at);
  CREATE TABLE note_index (
    vault_id TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    title TEXT NOT NULL,
    aliases TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (vault_id, path)
  );
  CREATE TABLE note_links (
    vault_id TEXT NOT NULL,
    src TEXT NOT NULL,
    target TEXT NOT NULL
  );
  CREATE INDEX note_links_src ON note_links(vault_id, src);
  CREATE TABLE note_tags (
    vault_id TEXT NOT NULL,
    path TEXT NOT NULL,
    tag TEXT NOT NULL
  );
  CREATE INDEX note_tags_vault ON note_tags(vault_id, tag);
  CREATE INDEX note_tags_path ON note_tags(vault_id, path);
  CREATE VIRTUAL TABLE note_fts USING fts5(vault_id UNINDEXED, path UNINDEXED, title, body, tokenize = 'unicode61 remove_diacritics 2');
  CREATE TABLE extensions (
    id TEXT PRIMARY KEY,
    manifest TEXT NOT NULL,
    code TEXT NOT NULL,
    hash TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'upload',
    installed_at TEXT NOT NULL
  );
  CREATE TABLE vault_extensions (
    vault_id TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE,
    extension_id TEXT NOT NULL REFERENCES extensions(id) ON DELETE CASCADE,
    PRIMARY KEY (vault_id, extension_id)
  );
  CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    user_id TEXT,
    action TEXT NOT NULL,
    target TEXT,
    details TEXT
  );
  `,
  /* 2: profiles, groups + share codes, password protection */ `
  ALTER TABLE users ADD COLUMN avatar BLOB;
  ALTER TABLE users ADD COLUMN avatar_version INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE users ADD COLUMN presence TEXT NOT NULL DEFAULT 'online';
  ALTER TABLE users ADD COLUMN allow_invites INTEGER NOT NULL DEFAULT 1;
  CREATE TABLE groups (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    description TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE TABLE group_members (
    group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    added_at TEXT NOT NULL,
    PRIMARY KEY (group_id, user_id)
  );
  CREATE INDEX group_members_user ON group_members(user_id);
  CREATE TABLE vault_share_codes (
    id TEXT PRIMARY KEY,
    vault_id TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL UNIQUE,
    hint TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('editor', 'viewer')),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    used_by_group TEXT,
    revoked_at TEXT
  );
  CREATE INDEX vault_share_codes_vault ON vault_share_codes(vault_id);
  CREATE TABLE group_vaults (
    group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    vault_id TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('editor', 'viewer')),
    max_role TEXT NOT NULL CHECK (max_role IN ('editor', 'viewer')),
    linked_at TEXT NOT NULL,
    linked_by TEXT,
    via_code_id TEXT,
    PRIMARY KEY (group_id, vault_id)
  );
  CREATE INDEX group_vaults_vault ON group_vaults(vault_id);
  CREATE TABLE protections (
    id TEXT PRIMARY KEY,
    vault_id TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    is_folder INTEGER NOT NULL DEFAULT 0,
    password_hash TEXT NOT NULL,
    lock_read INTEGER NOT NULL DEFAULT 0,
    created_by TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (vault_id, path)
  );
  CREATE TABLE protection_unlocks (
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    protection_id TEXT NOT NULL REFERENCES protections(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    PRIMARY KEY (session_id, protection_id)
  );
  CREATE TABLE protection_failures (
    user_id TEXT NOT NULL,
    protection_id TEXT NOT NULL,
    at TEXT NOT NULL
  );
  CREATE INDEX protection_failures_idx ON protection_failures(user_id, protection_id, at);
  `,
  `
  CREATE TABLE branding (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    icon BLOB,
    icon_version INTEGER NOT NULL DEFAULT 0
  );
  INSERT INTO branding (id) VALUES (1);
  `,
  /* 4: note properties, vault overview (groups, archive), reader mode, file order */ `
  CREATE TABLE note_props (
    vault_id TEXT NOT NULL,
    path TEXT NOT NULL,
    props TEXT NOT NULL,
    embeds TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (vault_id, path)
  );
  ALTER TABLE vaults ADD COLUMN read_mode_default INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE vault_groups (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    layout TEXT NOT NULL DEFAULT 'grid',
    sort TEXT NOT NULL DEFAULT 'manual',
    position REAL NOT NULL DEFAULT 0,
    collapsed INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX vault_groups_user ON vault_groups(user_id);
  CREATE TABLE vault_user_state (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    vault_id TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE,
    group_id TEXT REFERENCES vault_groups(id) ON DELETE SET NULL,
    position REAL,
    archived INTEGER NOT NULL DEFAULT 0,
    last_opened_at TEXT,
    PRIMARY KEY (user_id, vault_id)
  );
  CREATE TABLE user_prefs (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (user_id, key)
  );
  ALTER TABLE users ADD COLUMN archive_lock TEXT NOT NULL DEFAULT 'none';
  ALTER TABLE users ADD COLUMN archive_pin_hash TEXT;
  CREATE TABLE archive_unlocks (
    session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL
  );
  CREATE TABLE archive_failures (
    user_id TEXT NOT NULL,
    at TEXT NOT NULL
  );
  CREATE INDEX archive_failures_idx ON archive_failures(user_id, at);
  CREATE TABLE file_order (
    vault_id TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE,
    folder TEXT NOT NULL,
    names TEXT NOT NULL,
    PRIMARY KEY (vault_id, folder)
  );
  `,
  /* 5: vault icon */ `
  ALTER TABLE vaults ADD COLUMN icon TEXT;
  `,
  /* 6: extension settings per vault (kept while an extension is disabled) */ `
  CREATE TABLE vault_extension_settings (
    vault_id TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE,
    extension_id TEXT NOT NULL,
    settings TEXT NOT NULL,
    PRIMARY KEY (vault_id, extension_id)
  );
  `,
  /* 7: hide vaults from the overview search, invite links, Textmarker replaced by native highlights */ `
  ALTER TABLE vaults ADD COLUMN hide_from_search INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE invites (
    id TEXT PRIMARY KEY,
    token TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL DEFAULT '',
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT,
    max_uses INTEGER,
    uses INTEGER NOT NULL DEFAULT 0,
    vaults TEXT NOT NULL DEFAULT '[]'
  );
  CREATE TABLE invite_uses (
    invite_id TEXT NOT NULL REFERENCES invites(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    used_at TEXT NOT NULL,
    PRIMARY KEY (invite_id, user_id)
  );
  DELETE FROM vault_extension_settings WHERE extension_id = 'textmarker';
  DELETE FROM vault_extensions WHERE extension_id = 'textmarker';
  DELETE FROM extensions WHERE id = 'textmarker';
  `,
  /* 8 (2.0): extension system removed (TOC, word stats and custom order are native; their vault
     settings and the order moved to .vault/ before this migration), note_index replaced by note_props,
     per-user interface settings */ `
  DROP TABLE vault_extension_settings;
  DROP TABLE vault_extensions;
  DROP TABLE extensions;
  DROP TABLE file_order;
  DROP TABLE note_index;
  ALTER TABLE note_props ADD COLUMN stats TEXT;
  UPDATE users SET capabilities = (SELECT json_group_array(value) FROM json_each(users.capabilities) WHERE value != 'extension.manage');
  UPDATE settings SET value = (SELECT json_group_array(value) FROM json_each(settings.value) WHERE value != 'extension.manage') WHERE key = 'defaultCapabilities';
  INSERT INTO user_prefs (user_id, key, value)
    SELECT user_id, 'settings', json_object('overview', json_object('alwaysShowSearch', json(value))) FROM user_prefs WHERE key = 'overview.alwaysShowSearch'
    ON CONFLICT(user_id, key) DO UPDATE SET value = json_patch(user_prefs.value, excluded.value);
  DELETE FROM user_prefs WHERE key = 'overview.alwaysShowSearch';
  CREATE INDEX file_versions_path ON file_versions(vault_id, path, created_at);
  `,
  /* 9 (2.1): invites can be deactivated, recently opened notes (start page widget) */ `
  ALTER TABLE invites ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE recent_files (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    vault_id TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    opened_at TEXT NOT NULL,
    PRIMARY KEY (user_id, vault_id, path)
  );
  CREATE INDEX recent_files_user ON recent_files(user_id, opened_at);
  `,
  /* 10 (2.2): recently edited notes (start page widget "Weitermachen") */ `
  ALTER TABLE recent_files ADD COLUMN edited_at TEXT;
  CREATE INDEX recent_files_edited ON recent_files(user_id, edited_at);
  `,
  /* 11 (2.3): Ask AI – LLM connections, models, chats with a message tree, folders, presets, attachments */ `
  CREATE TABLE ai_connections (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    base_url TEXT NOT NULL,
    api_key_enc TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    headers_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );
  CREATE TABLE ai_models (
    id TEXT PRIMARY KEY,
    connection_id TEXT NOT NULL REFERENCES ai_connections(id) ON DELETE CASCADE,
    model_id TEXT NOT NULL,
    display_name TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 0,
    is_default INTEGER NOT NULL DEFAULT 0,
    vision INTEGER NOT NULL DEFAULT 0,
    system_prompt TEXT NOT NULL DEFAULT '',
    params_json TEXT NOT NULL DEFAULT '{}',
    access TEXT NOT NULL DEFAULT 'all',
    sort INTEGER NOT NULL DEFAULT 0,
    UNIQUE (connection_id, model_id)
  );
  CREATE TABLE ai_model_users (
    model_id TEXT NOT NULL REFERENCES ai_models(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (model_id, user_id)
  );
  CREATE TABLE ai_model_groups (
    model_id TEXT NOT NULL REFERENCES ai_models(id) ON DELETE CASCADE,
    group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    PRIMARY KEY (model_id, group_id)
  );
  CREATE TABLE ai_folders (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE TABLE ai_chats (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    folder_id TEXT REFERENCES ai_folders(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    model_id TEXT,
    pinned INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    system_prompt TEXT NOT NULL DEFAULT '',
    params_json TEXT NOT NULL DEFAULT '{}',
    current_leaf_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX ai_chats_user ON ai_chats(user_id, updated_at);
  CREATE TABLE ai_messages (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES ai_chats(id) ON DELETE CASCADE,
    parent_id TEXT,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    model_id TEXT,
    model_name TEXT,
    attachments_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'done',
    error TEXT,
    tokens_in INTEGER,
    tokens_out INTEGER,
    duration_ms INTEGER,
    created_at TEXT NOT NULL
  );
  CREATE INDEX ai_messages_chat ON ai_messages(chat_id, created_at);
  CREATE TABLE ai_files (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    chat_id TEXT REFERENCES ai_chats(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    kind TEXT NOT NULL,
    text_content TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX ai_files_user ON ai_files(user_id, created_at);
  CREATE TABLE ai_presets (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    model_id TEXT,
    system_prompt TEXT NOT NULL DEFAULT '',
    params_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );
  `,
  /* 12 (2.4): Ask AI – thoughts of reasoning models, web search sources and more per message, memory, temporary chats */ `
  ALTER TABLE ai_messages ADD COLUMN reasoning TEXT NOT NULL DEFAULT '';
  ALTER TABLE ai_messages ADD COLUMN reasoning_ms INTEGER;
  ALTER TABLE ai_messages ADD COLUMN extra_json TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE ai_models ADD COLUMN thinking INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE ai_chats ADD COLUMN temporary INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE ai_memories (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'manual',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX ai_memories_user ON ai_memories(user_id, updated_at);
  `,
  /* 13 (2.5): Ask AI – usage statistics (no contents; kept when chats are deleted), sign-in state of ChatGPT connections */ `
  ALTER TABLE ai_connections ADD COLUMN oauth_json TEXT;
  CREATE TABLE ai_usage (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,
    user_id TEXT,
    user_name TEXT NOT NULL DEFAULT '',
    connection_id TEXT,
    connection_name TEXT NOT NULL DEFAULT '',
    provider TEXT NOT NULL DEFAULT '',
    model_id TEXT,
    model_name TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL,
    tokens_in INTEGER,
    tokens_out INTEGER,
    duration_ms INTEGER,
    ok INTEGER NOT NULL DEFAULT 1,
    error_code TEXT
  );
  CREATE INDEX ai_usage_ts ON ai_usage(ts);
  INSERT INTO ai_usage (ts, user_id, user_name, connection_id, connection_name, provider, model_id, model_name, kind, tokens_in, tokens_out, duration_ms, ok)
    SELECT m.created_at, c.user_id, COALESCE(u.display_name, u.username, ''), mo.connection_id, COALESCE(co.name, ''), COALESCE(co.type, ''), m.model_id, COALESCE(m.model_name, ''), 'chat',
           m.tokens_in, m.tokens_out, m.duration_ms, CASE WHEN m.status = 'error' THEN 0 ELSE 1 END
    FROM ai_messages m
    JOIN ai_chats c ON c.id = m.chat_id
    LEFT JOIN users u ON u.id = c.user_id
    LEFT JOIN ai_models mo ON mo.id = m.model_id
    LEFT JOIN ai_connections co ON co.id = mo.connection_id
    WHERE m.role = 'assistant' AND m.status != 'streaming';
  `,
  // 14 (2.6): Claude plan through Claude Code – such a connection belongs to one user.
  `ALTER TABLE ai_connections ADD COLUMN owner_id TEXT REFERENCES users(id) ON DELETE SET NULL;`,
  // 15 (2.7): test mode – a Claude connection shared with everyone (only honoured with AI_CLAUDE_SHARE_ALL=1).
  `ALTER TABLE ai_connections ADD COLUMN shared_all INTEGER NOT NULL DEFAULT 0;`,
  // 16 (2.8): reasoning levels a model offers (comma-separated; '' = the default levels when it thinks).
  `ALTER TABLE ai_models ADD COLUMN efforts TEXT NOT NULL DEFAULT '';`,
  // 17 (2.11): body links and embeds in document order for bases (file.links/file.embeds like Obsidian); filled on the next index run.
  `ALTER TABLE note_props ADD COLUMN refs TEXT;`,
  // 18 (2.13): presets of an Ask AI folder (model, thinking, web search, system prompt, parameters) for its new chats.
  `ALTER TABLE ai_folders ADD COLUMN settings_json TEXT;`,
  /* 19 (2.14): Ask AI – skills (Agent Skills format), MCP servers and their sign-ins, "always allow" of tool calls */ `
  CREATE TABLE ai_skills (
    id TEXT PRIMARY KEY,
    owner_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    body TEXT NOT NULL,
    meta_json TEXT NOT NULL DEFAULT '{}',
    files_json TEXT NOT NULL DEFAULT '[]',
    enabled INTEGER NOT NULL DEFAULT 1,
    access TEXT NOT NULL DEFAULT 'all',
    source TEXT NOT NULL DEFAULT 'manual',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX ai_skills_name ON ai_skills(COALESCE(owner_id, ''), name);
  CREATE TABLE ai_skill_users (
    skill_id TEXT NOT NULL REFERENCES ai_skills(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (skill_id, user_id)
  );
  CREATE TABLE ai_skill_groups (
    skill_id TEXT NOT NULL REFERENCES ai_skills(id) ON DELETE CASCADE,
    group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    PRIMARY KEY (skill_id, group_id)
  );
  CREATE TABLE ai_mcp_servers (
    id TEXT PRIMARY KEY,
    owner_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    transport TEXT NOT NULL,
    url TEXT NOT NULL DEFAULT '',
    command TEXT NOT NULL DEFAULT '',
    args_json TEXT NOT NULL DEFAULT '[]',
    env_enc TEXT,
    headers_enc TEXT,
    auth TEXT NOT NULL DEFAULT 'none',
    oauth_json TEXT,
    oauth_enc TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    access TEXT NOT NULL DEFAULT 'all',
    default_on INTEGER NOT NULL DEFAULT 1,
    timeout_ms INTEGER NOT NULL DEFAULT 60000,
    policy_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE ai_mcp_server_users (
    server_id TEXT NOT NULL REFERENCES ai_mcp_servers(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (server_id, user_id)
  );
  CREATE TABLE ai_mcp_server_groups (
    server_id TEXT NOT NULL REFERENCES ai_mcp_servers(id) ON DELETE CASCADE,
    group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    PRIMARY KEY (server_id, group_id)
  );
  CREATE TABLE ai_mcp_tokens (
    server_id TEXT NOT NULL REFERENCES ai_mcp_servers(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    tokens_enc TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (server_id, user_id)
  );
  CREATE TABLE ai_tool_grants (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source TEXT NOT NULL,
    tool TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, source, tool)
  );
  `,
  /* 20 (2.14.0): "allow in this chat" for tool calls, and the users' own rules for the tools of shared MCP servers */ `
  CREATE TABLE ai_chat_tool_grants (
    chat_id TEXT NOT NULL REFERENCES ai_chats(id) ON DELETE CASCADE,
    source TEXT NOT NULL,
    tool TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (chat_id, source, tool)
  );
  CREATE TABLE ai_mcp_user_prefs (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    server_id TEXT NOT NULL REFERENCES ai_mcp_servers(id) ON DELETE CASCADE,
    policy_json TEXT NOT NULL,
    PRIMARY KEY (user_id, server_id)
  );
  `,
  /* 21 (2.15.0): more tool turns per answer – a stored old default (8) becomes the new one (20) */ `
  UPDATE settings SET value = json_set(value, '$.tools.maxTurns', 20)
    WHERE key = 'ai' AND json_valid(value) AND json_extract(value, '$.tools.maxTurns') = 8;
  `,
  /* 22 (2.17.0): image generation – image models, settings per connection, ComfyUI workflows, the pictures made */ `
  ALTER TABLE ai_models ADD COLUMN kind TEXT NOT NULL DEFAULT 'chat';
  ALTER TABLE ai_models ADD COLUMN image_json TEXT;
  ALTER TABLE ai_connections ADD COLUMN options_json TEXT;
  CREATE TABLE ai_image_workflows (
    id TEXT PRIMARY KEY,
    connection_id TEXT NOT NULL REFERENCES ai_connections(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    workflow_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE ai_images (
    file_id TEXT PRIMARY KEY REFERENCES ai_files(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    chat_id TEXT REFERENCES ai_chats(id) ON DELETE SET NULL,
    message_id TEXT,
    model_id TEXT,
    model_name TEXT NOT NULL DEFAULT '',
    prompt TEXT NOT NULL,
    revised_prompt TEXT,
    params_json TEXT NOT NULL DEFAULT '{}',
    seed INTEGER,
    width INTEGER NOT NULL DEFAULT 0,
    height INTEGER NOT NULL DEFAULT 0,
    source_file_id TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX ai_images_user ON ai_images(user_id, created_at);
  `,
  /* 23 (2.17.1): drop ai_connections.options_json, which nothing ever used */ `
  ALTER TABLE ai_connections DROP COLUMN options_json;
  `,
  /*
   * 24 (2.18.1, B-1): up to 2.18.0 the prompt helper's text request was logged as pictures and ate the day's picture
   * limit; such rows (with input tokens, or of a text model) become the helper's own kind. Pictures never carry
   * tokens_in. Once only: a model the admin switches from image to chat later must not turn its pictures into prompts.
   */ `
  UPDATE ai_usage SET kind = 'prompt'
    WHERE kind = 'image' AND (tokens_in IS NOT NULL OR model_id IN (SELECT id FROM ai_models WHERE kind <> 'image'));
  `,
  /* 25 (2.18.1, X-7): lookups by chat (its files and pictures, deleting a chat) and by parent message (variants, branches) */ `
  CREATE INDEX IF NOT EXISTS ai_files_chat ON ai_files(chat_id);
  CREATE INDEX IF NOT EXISTS ai_images_chat ON ai_images(chat_id);
  CREATE INDEX IF NOT EXISTS ai_messages_parent ON ai_messages(parent_id);
  `,
  /*
   * 26 (2.18.1, X-5): note_fts filters by its UNINDEXED columns scanned the whole table on every re-index. The new
   * table maps each note to its FTS rowid (indexed), so updates delete by rowid. Existing rows are mapped once (one
   * scan); duplicates and FTS rows without a note (nothing could reach them any more) go. Safe to run again.
   */ `
  CREATE TABLE IF NOT EXISTS note_fts_ids (
    vault_id TEXT NOT NULL,
    path TEXT NOT NULL,
    fts_rowid INTEGER NOT NULL,
    PRIMARY KEY (vault_id, path)
  );
  INSERT OR REPLACE INTO note_fts_ids (vault_id, path, fts_rowid) SELECT vault_id, path, MAX(rowid) FROM note_fts GROUP BY vault_id, path;
  DELETE FROM note_fts_ids WHERE NOT EXISTS (SELECT 1 FROM note_props p WHERE p.vault_id = note_fts_ids.vault_id AND p.path = note_fts_ids.path);
  DELETE FROM note_fts WHERE rowid NOT IN (SELECT fts_rowid FROM note_fts_ids);
  `,
  /*
   * 27 (2.18.3, Q-198): the file each note was indexed from (index format, mtime, size) – the first tree build after a
   * restart skips unchanged notes instead of indexing every note again. A note without a row is indexed again. Own
   * table (not a column of note_props): safe to run again. Its rows go with the vault.
   */ `
  CREATE TABLE IF NOT EXISTS note_stamps (
    vault_id TEXT NOT NULL,
    path TEXT NOT NULL,
    stamp TEXT NOT NULL,
    PRIMARY KEY (vault_id, path)
  );
  CREATE TRIGGER IF NOT EXISTS note_stamps_vault_gone AFTER DELETE ON vaults BEGIN
    DELETE FROM note_stamps WHERE vault_id = OLD.id;
  END;
  `,
  /*
   * (2.19, KI-C, K12): ratings of answers – thumbs up/down with reasons and an optional comment, one per answer. The
   * statistics count them per model, so a row outlives its answer (like ai_usage): when the answer goes (chat deleted,
   * retention, user deleted) the link and the comment go, rating, reasons and model stay. Safe to run again.
   */ `
  CREATE TABLE IF NOT EXISTS ai_feedback (
    id TEXT PRIMARY KEY,
    message_id TEXT UNIQUE,
    user_id TEXT,
    model_id TEXT,
    model_name TEXT NOT NULL DEFAULT '',
    rating INTEGER NOT NULL,
    reasons_json TEXT NOT NULL DEFAULT '[]',
    comment TEXT,
    source TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ai_feedback_time ON ai_feedback(updated_at);
  CREATE TRIGGER IF NOT EXISTS ai_feedback_message_gone AFTER DELETE ON ai_messages BEGIN
    UPDATE ai_feedback SET message_id = NULL, user_id = NULL, comment = NULL WHERE message_id = OLD.id;
  END;
  `,
  /*
   * 2.19 (K3): the fixed knowledge of a chat folder (project) – notes and folders of vaults (read with the user's
   * rights at every question, never copied) and uploaded files (rows of ai_files; kept from the clean-up of files
   * without a chat while they are here). Goes with its folder. Safe to run again.
   */ `
  CREATE TABLE IF NOT EXISTS ai_folder_knowledge (
    id TEXT PRIMARY KEY,
    folder_id TEXT NOT NULL REFERENCES ai_folders(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    vault_id TEXT,
    path TEXT,
    file_id TEXT REFERENCES ai_files(id) ON DELETE CASCADE,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ai_folder_knowledge_folder ON ai_folder_knowledge(folder_id, sort);
  CREATE INDEX IF NOT EXISTS ai_folder_knowledge_file ON ai_folder_knowledge(file_id);
  `,
  /*
   * 2.19 (U-T, task overview): the tasks of each note (`- [ ]` …) with line, status character, text, due date and tags
   * (JSON). Filled by the indexer (INDEX_FORMAT 2 indexes every note again once). Its rows go with the vault. Safe to
   * run again.
   */ `
  CREATE TABLE IF NOT EXISTS note_tasks (
    vault_id TEXT NOT NULL,
    path TEXT NOT NULL,
    line INTEGER NOT NULL,
    status TEXT NOT NULL,
    done INTEGER NOT NULL,
    text TEXT NOT NULL,
    due TEXT,
    tags TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (vault_id, path, line)
  );
  CREATE TRIGGER IF NOT EXISTS note_tasks_vault_gone AFTER DELETE ON vaults BEGIN
    DELETE FROM note_tasks WHERE vault_id = OLD.id;
  END;
  `,  /*
   * 2.19 (KI-N, K6): the daily review of the start page per user and range ('today' | 'yesterday'): the day it is for,
   * a fingerprint of the changed notes it covers (a newer change makes it stale) and the review as JSON. Goes with its
   * user. Safe to run again.
   */ `
  CREATE TABLE IF NOT EXISTS ai_daily_reviews (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    since TEXT NOT NULL,
    day TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    review_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, since)
  );
  `,
  /*
   * 2.19 (KI-I, K10): tags on chats (lower case, nested with "/") and where an imported chat came from (ChatGPT or
   * Claude export id: the same chat is not imported twice). Both go with their chat. Safe to run again.
   */ `
  CREATE TABLE IF NOT EXISTS ai_chat_tags (
    chat_id TEXT NOT NULL REFERENCES ai_chats(id) ON DELETE CASCADE,
    tag TEXT NOT NULL,
    PRIMARY KEY (chat_id, tag)
  );
  CREATE INDEX IF NOT EXISTS ai_chat_tags_tag ON ai_chat_tags(tag);
  CREATE TABLE IF NOT EXISTS ai_chat_imports (
    chat_id TEXT PRIMARY KEY REFERENCES ai_chats(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source TEXT NOT NULL,
    source_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS ai_chat_imports_source ON ai_chat_imports(user_id, source, source_id);
  `,  /*
   * 2.19 (K3): a folder's instructions apply live to its chats. Chats that got a copy when they were made (up to 2.18)
   * and still hold exactly the folder's instructions lose the copy, so they do not get them twice (an edited copy stays
   * the chat's own prompt). Safe to run again.
   */ `
  UPDATE ai_chats SET system_prompt = ''
    WHERE folder_id IS NOT NULL AND system_prompt <> ''
      AND system_prompt = (SELECT json_extract(f.settings_json, '$.systemPrompt') FROM ai_folders f WHERE f.id = ai_chats.folder_id AND json_valid(f.settings_json));
  `,
  /*
   * 2.19 (KI-E, K4): embeddings of notes for "Ähnliche Notizen". One row per embedded note (by file id: a move keeps
   * it, deleting the file or its vault takes it along), with the model, the dimension, the stamp of the indexed file
   * (note_stamps) and a hash of the embedded text – only changed notes are embedded again. Its sections with their
   * heading, a plain-text snippet and the unit vector as Float32 BLOB. Protected notes never get rows. Safe to run again.
   */ `
  CREATE TABLE IF NOT EXISTS ai_embed_notes (
    file_id TEXT PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
    vault_id TEXT NOT NULL,
    model TEXT NOT NULL,
    dims INTEGER NOT NULL,
    stamp TEXT,
    hash TEXT NOT NULL,
    chunks INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ai_embed_notes_vault ON ai_embed_notes(vault_id);
  CREATE TABLE IF NOT EXISTS ai_embed_chunks (
    file_id TEXT NOT NULL REFERENCES ai_embed_notes(file_id) ON DELETE CASCADE,
    idx INTEGER NOT NULL,
    heading TEXT NOT NULL,
    snippet TEXT NOT NULL,
    vec BLOB NOT NULL,
    PRIMARY KEY (file_id, idx)
  );
  `,
  /*
   * 2.19.1 (B-6): a daily note made by "In Tagesnotiz" and the text it got besides the review section (its template
   * or date heading). The daily review compares the note with it instead of "new note": what the review itself made
   * is no change of the user's. Goes with the file. Safe to run again.
   */ `
  CREATE TABLE IF NOT EXISTS ai_review_created (
    file_id TEXT PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
    base TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  `,
  /*
   * 2.20 (extra 3): the gallery "Meine Apps": pinned views/mini apps with source and state, copied from an answer.
   * Goes with its user; outlives its chat/answer (origin set to NULL, like a saved note). Safe to run again.
   */ `
  CREATE TABLE IF NOT EXISTS ai_apps (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    kind TEXT NOT NULL,
    source TEXT NOT NULL,
    state_json TEXT,
    chat_id TEXT REFERENCES ai_chats(id) ON DELETE SET NULL,
    message_id TEXT REFERENCES ai_messages(id) ON DELETE SET NULL,
    block INTEGER,
    pinned INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ai_apps_user ON ai_apps(user_id, updated_at);
  CREATE INDEX IF NOT EXISTS ai_apps_message ON ai_apps(message_id);
  CREATE INDEX IF NOT EXISTS ai_apps_chat ON ai_apps(chat_id);
  `,
  /*
   * 2.20 (`vault.ai.ask`): the user's consent that an app of "Meine Apps" may ask the AI (1 allowed, 0 refused). Goes
   * with its app. Blocks of answers keep it in the message's extra, blocks of notes never. Safe to run again.
   */ `
  CREATE TABLE IF NOT EXISTS ai_app_consent (
    app_id TEXT PRIMARY KEY REFERENCES ai_apps(id) ON DELETE CASCADE,
    allowed INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  );
  `,
  /*
   * 2.21: the memory in categories – a fixed main category and a free topic per entry, in a table of their own (safe to
   * run again; goes with its entry). Entries without a row are "sonstiges" until the user sorts them in.
   */ `
  CREATE TABLE IF NOT EXISTS ai_memory_places (
    memory_id TEXT PRIMARY KEY REFERENCES ai_memories(id) ON DELETE CASCADE,
    category TEXT NOT NULL,
    topic TEXT NOT NULL DEFAULT ''
  );
  `,
  /*
   * 2.21: presets with more (description, symbol, thinking, level, web search as JSON), an order of the user's and one
   * default for new chats; and the preset a chat had applied last. Tables of their own (safe to run again); they go
   * with their preset or chat, a deleted preset leaves the chat without one.
   */ `
  CREATE TABLE IF NOT EXISTS ai_preset_extras (
    preset_id TEXT PRIMARY KEY REFERENCES ai_presets(id) ON DELETE CASCADE,
    extras_json TEXT NOT NULL DEFAULT '{}',
    sort INTEGER NOT NULL DEFAULT 0,
    is_default INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS ai_chat_presets (
    chat_id TEXT PRIMARY KEY REFERENCES ai_chats(id) ON DELETE CASCADE,
    preset_id TEXT NOT NULL REFERENCES ai_presets(id) ON DELETE CASCADE
  );
  `,
  /*
   * 2.22: goals of chats (/goal: the model keeps working until it is reached), messages queued while an answer runs,
   * and scheduled tasks with their runs. Tables of their own (safe to run again).
   */ `
  CREATE TABLE IF NOT EXISTS ai_chat_goals (
    chat_id TEXT PRIMARY KEY REFERENCES ai_chats(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    goal TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    turns_used INTEGER NOT NULL DEFAULT 0,
    max_turns INTEGER NOT NULL DEFAULT 10,
    summary TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ai_chat_queue (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES ai_chats(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    extras_json TEXT NOT NULL DEFAULT '{}',
    position INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ai_chat_queue_chat ON ai_chat_queue(chat_id, position);
  CREATE TABLE IF NOT EXISTS ai_schedules (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    prompt TEXT NOT NULL,
    trigger_json TEXT NOT NULL,
    model_id TEXT,
    preset_id TEXT,
    folder_id TEXT,
    allowed_tools_json TEXT NOT NULL DEFAULT '[]',
    target TEXT NOT NULL DEFAULT 'new',
    chat_id TEXT,
    max_turns INTEGER NOT NULL DEFAULT 1,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_by TEXT NOT NULL DEFAULT 'user',
    next_run_at TEXT,
    last_run_at TEXT,
    last_status TEXT,
    state_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ai_schedules_user ON ai_schedules(user_id);
  CREATE INDEX IF NOT EXISTS ai_schedules_next ON ai_schedules(enabled, next_run_at);
  CREATE TABLE IF NOT EXISTS ai_schedule_runs (
    id TEXT PRIMARY KEY,
    schedule_id TEXT NOT NULL REFERENCES ai_schedules(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    chat_id TEXT,
    message_id TEXT,
    trigger_info_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'running',
    needs_attention INTEGER NOT NULL DEFAULT 0,
    denied_json TEXT NOT NULL DEFAULT '[]',
    error TEXT,
    started_at TEXT NOT NULL,
    finished_at TEXT
  );
  CREATE INDEX IF NOT EXISTS ai_schedule_runs_schedule ON ai_schedule_runs(schedule_id, started_at);
  `,
  /*
   * 2.22: options of a chat's goal (model, tools … of its turns) and the hold of a chat's queue (after a stop, an
   * error or a restart it waits for "Fortsetzen"). Tables of their own (safe to run again).
   */ `
  CREATE TABLE IF NOT EXISTS ai_chat_goal_options (
    chat_id TEXT PRIMARY KEY REFERENCES ai_chats(id) ON DELETE CASCADE,
    options_json TEXT NOT NULL DEFAULT '{}'
  );
  CREATE TABLE IF NOT EXISTS ai_chat_queue_held (
    chat_id TEXT PRIMARY KEY REFERENCES ai_chats(id) ON DELETE CASCADE,
    held_at TEXT NOT NULL
  );
  `,
  /* 2.22: runs of a user by time (the limit per hour, the badge) without reading all runs (safe to run again). */ `
  CREATE INDEX IF NOT EXISTS ai_schedule_runs_user ON ai_schedule_runs(user_id, started_at);
  `,
  /*
   * 2.23 (ai_apps_extras): "Meine Apps" with own categories (at most one per app; deleting one leaves its apps without),
   * an own order (`sort`, NULL: new, before the sorted ones) and versions of "Bearbeiten lassen" (`versions_json`,
   * like `extra.uiVersions` of an answer; `ai_apps.source` is the version shown). Tables of their own (safe to run
   * again); an app without a row is unsorted, without category and without versions.
   */ `
  CREATE TABLE IF NOT EXISTS ai_app_categories (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ai_app_categories_user ON ai_app_categories(user_id, sort);
  CREATE TABLE IF NOT EXISTS ai_apps_extras (
    app_id TEXT PRIMARY KEY REFERENCES ai_apps(id) ON DELETE CASCADE,
    sort INTEGER,
    category_id TEXT REFERENCES ai_app_categories(id) ON DELETE SET NULL,
    versions_json TEXT
  );
  CREATE INDEX IF NOT EXISTS ai_apps_extras_category ON ai_apps_extras(category_id);
  `,
  /*
   * 2.23 (ai_file_library, page "Dateien"): files of the library (a row in `ai_library`: uploads sent or uploaded there,
   * pictures of the AI, files shown under answers, files of a folder's knowledge) outlive their chat (chat_id becomes
   * NULL) and are used in other chats (`ai_file_uses`, one row per chat). `origin` says who made a file ('ai' or
   * 'upload'). Tables of their own (safe to run again); rows go with the file or the chat. Existing files: everything
   * attached to a message of a chat that is not temporary, the pictures of the AI and the files of folders' knowledge
   * join the library; their chats are filled in as uses.
   */ `
  CREATE TABLE IF NOT EXISTS ai_library (
    file_id TEXT PRIMARY KEY REFERENCES ai_files(id) ON DELETE CASCADE,
    origin TEXT NOT NULL DEFAULT 'upload',
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ai_file_uses (
    file_id TEXT NOT NULL REFERENCES ai_files(id) ON DELETE CASCADE,
    chat_id TEXT NOT NULL REFERENCES ai_chats(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (file_id, chat_id)
  );
  CREATE INDEX IF NOT EXISTS ai_file_uses_chat ON ai_file_uses(chat_id);
  INSERT OR IGNORE INTO ai_library (file_id, origin, created_at)
    SELECT f.id,
        CASE WHEN f.id IN (SELECT file_id FROM ai_images)
               OR f.id IN (SELECT json_extract(j.value, '$.id') FROM ai_messages m, json_each(m.attachments_json) j WHERE m.role = 'assistant' AND json_valid(m.attachments_json))
             THEN 'ai' ELSE 'upload' END,
        f.created_at
      FROM ai_files f
      WHERE (f.chat_id IS NULL OR f.chat_id IN (SELECT id FROM ai_chats WHERE temporary = 0))
        AND (f.id IN (SELECT file_id FROM ai_images)
          OR f.id IN (SELECT file_id FROM ai_folder_knowledge WHERE file_id IS NOT NULL)
          OR f.id IN (SELECT json_extract(j.value, '$.id') FROM ai_messages m JOIN ai_chats c ON c.id = m.chat_id AND c.temporary = 0, json_each(m.attachments_json) j WHERE json_valid(m.attachments_json)));
  INSERT OR IGNORE INTO ai_file_uses (file_id, chat_id, created_at)
    SELECT f.id, f.chat_id, f.created_at FROM ai_files f JOIN ai_library l ON l.file_id = f.id WHERE f.chat_id IS NOT NULL;
  INSERT OR IGNORE INTO ai_file_uses (file_id, chat_id, created_at)
    SELECT f.id, m.chat_id, MIN(m.created_at)
      FROM ai_messages m JOIN ai_chats c ON c.id = m.chat_id AND c.temporary = 0, json_each(m.attachments_json) j
      JOIN ai_files f ON f.id = json_extract(j.value, '$.id') AND f.user_id = c.user_id
      JOIN ai_library l ON l.file_id = f.id
      WHERE json_valid(m.attachments_json)
      GROUP BY f.id, m.chat_id;
  `,
  /*
   * 2.24 (ai_memory_categories): the user's own categories of the memory besides the fixed ones ("Aquaristik",
   * "Laufen"), with a description for the task model. An entry's place (`ai_memory_places.category`) holds "u:<id>".
   * Deleting one moves its entries to "sonstiges" (in code; a place pointing nowhere also reads as "sonstiges"). A
   * table of its own (safe to run again); goes with its user.
   */ `
  CREATE TABLE IF NOT EXISTS ai_memory_categories (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    sort INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS ai_memory_categories_name ON ai_memory_categories(user_id, name COLLATE NOCASE);
  `,
  /*
   * 2.24 (ai_chat_knowledge): the knowledge of a single chat ("Wissen für diesen Chat") – a whole vault, a folder or a
   * note, read anew with the user's rights at every question (like a folder's knowledge, never copied). Goes with its
   * chat. A table of its own (safe to run again).
   */ `
  CREATE TABLE IF NOT EXISTS ai_chat_knowledge (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES ai_chats(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    vault_id TEXT,
    path TEXT,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ai_chat_knowledge_chat ON ai_chat_knowledge(chat_id, sort);
  `,
  /*
   * 2.24 (ai_schedule_extras): what a scheduled task may reach – its scope (all vaults, one vault, one folder or one
   * note; outside it nothing is visible to a run), the built-in tools switched on or off, the MCP servers (NULL = those
   * on by default) and the skills that go with every run (as if called with /name). A table of its own (safe to run
   * again); a task without a row keeps the behaviour of 2.22 (all vaults, the user's defaults).
   */ `
  CREATE TABLE IF NOT EXISTS ai_schedule_extras (
    schedule_id TEXT PRIMARY KEY REFERENCES ai_schedules(id) ON DELETE CASCADE,
    scope_json TEXT NOT NULL DEFAULT '{"kind":"all"}',
    tools_json TEXT NOT NULL DEFAULT '{}',
    mcp_json TEXT,
    skills_json TEXT NOT NULL DEFAULT '[]'
  );
  -- Due tasks of a vault by date (the scheduler's tick, P1-10).
  CREATE INDEX IF NOT EXISTS note_tasks_due ON note_tasks(vault_id, done, due);
  `,
  /*
   * 2.24 (ai_file_derived, F1-08): bytes of the files made from a stored file (cached preview, thumbnail), so the
   * space of a user's library is a SUM over the database instead of four stat calls per file. A table of its own
   * (safe to run again); files without a row count with their own size only.
   */ `
  CREATE TABLE IF NOT EXISTS ai_file_derived (
    file_id TEXT PRIMARY KEY REFERENCES ai_files(id) ON DELETE CASCADE,
    bytes INTEGER NOT NULL DEFAULT 0
  );
  `,
  /*
   * 2.24 (ai_chat_goal_state): what a goal carries from round to round – the model's progress note (`goal_progress`),
   * the tool calls of the last round with their results (shortened) and its closing status, rounds in a row without
   * progress, retries after errors, what the server does right now (`notice`) and the tools the user allowed
   * beforehand for this goal (`allowed_json`, V9: `source:key` like a scheduled task; they end with the goal). A table of its own (safe to run
   * again); goes with its chat. A goal without a row starts empty.
   */ `
  CREATE TABLE IF NOT EXISTS ai_chat_goal_state (
    chat_id TEXT PRIMARY KEY REFERENCES ai_chats(id) ON DELETE CASCADE,
    progress_json TEXT NOT NULL DEFAULT '',
    carry_json TEXT NOT NULL DEFAULT '[]',
    carry_turn INTEGER NOT NULL DEFAULT 0,
    last_status TEXT NOT NULL DEFAULT '',
    idle_turns INTEGER NOT NULL DEFAULT 0,
    retries INTEGER NOT NULL DEFAULT 0,
    notice TEXT NOT NULL DEFAULT '',
    allowed_json TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL
  );
  `,
  /*
   * 2.24 (link_previews): metadata of linked web pages for link cards (title, description, picture), fetched by the
   * server and kept 7 days (a failed fetch only briefly, `error` set). `link_preview_images` maps the hash in a proxied
   * picture address (/link-preview/image?u=…) to the picture's own address; the re-encoded picture lies on disk
   * (data/link-previews). Tables of their own (safe to run again); nothing belongs to a user.
   */ `
  CREATE TABLE IF NOT EXISTS link_previews (
    url_hash TEXT PRIMARY KEY,
    url TEXT NOT NULL,
    json TEXT,
    error TEXT,
    fetched_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS link_previews_fetched ON link_previews(fetched_at);
  CREATE TABLE IF NOT EXISTS link_preview_images (
    hash TEXT PRIMARY KEY,
    url TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  `,
  /*
   * 2.25 (ai_schedule_run_backlog, P1-04): what a scheduled run took from its task when it started – the note events
   * (path, kind) taken from `pending`, or the due keys marked as handled in `state.due`. A run that ends removes its
   * row; a run cut off by a restart gives them back once (`Scheduler.recoverInterrupted`), so the next tick handles
   * them. A table of its own (safe to run again); runs from before have no row (nothing to give back).
   */ `
  CREATE TABLE IF NOT EXISTS ai_schedule_run_backlog (
    run_id TEXT PRIMARY KEY,
    schedule_id TEXT NOT NULL REFERENCES ai_schedules(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    vault_id TEXT NOT NULL,
    items_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ai_schedule_run_backlog_schedule ON ai_schedule_run_backlog(schedule_id);
  `,
  /*
   * 2.25 (ai_chat_forks, C1): a chat made by "Forken" / "Ab hier forken" points to its original. The original may go
   * (`source_chat_id` NULL: "Original gelöscht"), the fork stays. `source_message_id` is the last copied message of the
   * original, `fork_message_id` its copy in the fork (where the "Fork ab hier" line goes), `copied` the number of
   * copied messages, `whole` 1 for the whole visible chat. A table of its own (safe to run again).
   */ `
  CREATE TABLE IF NOT EXISTS ai_chat_forks (
    chat_id TEXT PRIMARY KEY REFERENCES ai_chats(id) ON DELETE CASCADE,
    source_chat_id TEXT REFERENCES ai_chats(id) ON DELETE SET NULL,
    source_message_id TEXT,
    source_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    fork_message_id TEXT,
    copied INTEGER NOT NULL DEFAULT 0,
    whole INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ai_chat_forks_source ON ai_chat_forks(source_chat_id);
  `,
  /*
   * 2.25 (group_policies, user_overrides, Paket A): groups carry rights. `group_policies` per group: capabilities
   * (never user.manage/group.manage), the space of the library "Dateien" per member (`ai_quota_mb`, NULL = server value,
   * 0 = none), the allowed tool families (`ai_tools_json`, NULL = all the admin allows) and pictures per day (NULL =
   * server value). `user_overrides` holds a personal quota that goes before the groups. The group "Standard" (from the
   * old setting `defaultCapabilities`, every existing user a member) is made at start by `UserService.ensureDefaultGroup`
   * – it needs the setting and new ids. Tables of their own (safe to run again).
   */ `
  CREATE TABLE IF NOT EXISTS group_policies (
    group_id TEXT PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE,
    capabilities_json TEXT NOT NULL DEFAULT '[]',
    ai_quota_mb INTEGER,
    ai_tools_json TEXT,
    image_daily_limit INTEGER,
    updated_at TEXT
  );
  CREATE TABLE IF NOT EXISTS user_overrides (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    ai_quota_mb INTEGER
  );
  `,
  /*
   * 2.25 (audit_filters, ai_schedule_admin_pause, E7): indexes for the filters of Administration → Protokoll (time,
   * user, action; the list pages by id), and the pause of a scheduled task by an admin – a state of its own the owner
   * cannot lift (`enabled` is 0 while the row exists; `was_enabled` is what "Fortsetzen" restores). Safe to run again.
   */ `
  CREATE INDEX IF NOT EXISTS audit_log_at ON audit_log(at);
  CREATE INDEX IF NOT EXISTS audit_log_user ON audit_log(user_id, id);
  CREATE INDEX IF NOT EXISTS audit_log_action ON audit_log(action, id);
  CREATE TABLE IF NOT EXISTS ai_schedule_admin_pause (
    schedule_id TEXT PRIMARY KEY REFERENCES ai_schedules(id) ON DELETE CASCADE,
    paused_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    paused_at TEXT NOT NULL,
    was_enabled INTEGER NOT NULL DEFAULT 1
  );
  `,
  /*
   * 2.25 (ai_folder_shares, ai_chat_shares, Paket B): an AI folder shared with users or groups (role viewer: read all
   * chats in it, fork them, start own chats in it; editor: also change the folder's knowledge and instructions), a chat
   * shared for reading with users or groups. Each row names exactly one user or one group; partial unique indexes keep
   * one row per folder/chat and target. Indexes for "Mit mir geteilt" (by user, by group) and for the chats of a folder.
   * Tables of their own (safe to run again).
   */ `
  CREATE TABLE IF NOT EXISTS ai_folder_shares (
    folder_id TEXT NOT NULL REFERENCES ai_folders(id) ON DELETE CASCADE,
    user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    group_id TEXT REFERENCES groups(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'viewer' CHECK (role IN ('viewer', 'editor')),
    created_at TEXT NOT NULL,
    CHECK ((user_id IS NULL) <> (group_id IS NULL))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS ai_folder_shares_user_u ON ai_folder_shares(folder_id, user_id) WHERE user_id IS NOT NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS ai_folder_shares_group_u ON ai_folder_shares(folder_id, group_id) WHERE group_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS ai_folder_shares_user ON ai_folder_shares(user_id) WHERE user_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS ai_folder_shares_group ON ai_folder_shares(group_id) WHERE group_id IS NOT NULL;
  CREATE TABLE IF NOT EXISTS ai_chat_shares (
    chat_id TEXT NOT NULL REFERENCES ai_chats(id) ON DELETE CASCADE,
    user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    group_id TEXT REFERENCES groups(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    CHECK ((user_id IS NULL) <> (group_id IS NULL))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS ai_chat_shares_user_u ON ai_chat_shares(chat_id, user_id) WHERE user_id IS NOT NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS ai_chat_shares_group_u ON ai_chat_shares(chat_id, group_id) WHERE group_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS ai_chat_shares_user ON ai_chat_shares(user_id) WHERE user_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS ai_chat_shares_group ON ai_chat_shares(group_id) WHERE group_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS ai_chats_folder ON ai_chats(folder_id);
  `,
  /*
   * 2.25 (ai_folder_authors, ai_chat_folder_consent, S-181): who changed a folder's instructions and who added to its
   * knowledge last (existing folders: the owner, at the folder's creation), with a version that moves on with each
   * change; and per chat the consent for reading tools in a shared folder with someone else's instructions, bound to
   * that version. User ids without a foreign key: an author whose account is gone stays someone else. Tables of their
   * own (safe to run again).
   */ `
  CREATE TABLE IF NOT EXISTS ai_folder_authors (
    folder_id TEXT PRIMARY KEY REFERENCES ai_folders(id) ON DELETE CASCADE,
    prompt_by TEXT NOT NULL,
    prompt_at TEXT NOT NULL,
    knowledge_by TEXT NOT NULL,
    knowledge_at TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 0
  );
  INSERT OR IGNORE INTO ai_folder_authors (folder_id, prompt_by, prompt_at, knowledge_by, knowledge_at, version)
    SELECT id, user_id, created_at, user_id, created_at, 0 FROM ai_folders;
  CREATE TABLE IF NOT EXISTS ai_chat_folder_consent (
    chat_id TEXT PRIMARY KEY REFERENCES ai_chats(id) ON DELETE CASCADE,
    folder_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
  `,
  /*
   * 2.25.1 (ai_connection_access, Paket C): who may use a connection ("Endpunkt"): no row = everyone with Ask AI,
   * `restricted` = only the users and groups listed. Applies on top of the model's own access list. Tables of their
   * own (safe to run again).
   */ `
  CREATE TABLE IF NOT EXISTS ai_connection_access (
    connection_id TEXT PRIMARY KEY REFERENCES ai_connections(id) ON DELETE CASCADE,
    access TEXT NOT NULL DEFAULT 'all' CHECK (access IN ('all', 'restricted'))
  );
  CREATE TABLE IF NOT EXISTS ai_connection_users (
    connection_id TEXT NOT NULL REFERENCES ai_connections(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (connection_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS ai_connection_groups (
    connection_id TEXT NOT NULL REFERENCES ai_connections(id) ON DELETE CASCADE,
    group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    PRIMARY KEY (connection_id, group_id)
  );
  `,
  /*
   * 2.25.1 (group_order, Paket A): the order of the groups set by dragging them in Administration › Gruppen. Groups
   * without a row follow by name. A table of its own (safe to run again).
   */ `
  CREATE TABLE IF NOT EXISTS group_order (
    group_id TEXT PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE,
    position INTEGER NOT NULL
  );
  `,
  /*
   * 2.25.1 (ai_chat_goal_plan, Paket D2): /goal like Claude Code – the round plan of a goal (one focus per round,
   * open/current/done), the checker's verdict of every round, the model's own "done" (`goal_complete`, only a claim
   * now) and the answer of a round whose check is still due (survives a restart: resuming runs the check first). A
   * table of its own (safe to run again); goes with its chat.
   */ `
  CREATE TABLE IF NOT EXISTS ai_chat_goal_plan (
    chat_id TEXT PRIMARY KEY REFERENCES ai_chats(id) ON DELETE CASCADE,
    plan_json TEXT NOT NULL DEFAULT '[]',
    checks_json TEXT NOT NULL DEFAULT '[]',
    claim TEXT NOT NULL DEFAULT '',
    claim_answer TEXT NOT NULL DEFAULT '',
    pending_answer TEXT NOT NULL DEFAULT '',
    pending_noted INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );
  `,
  /*
   * 2.25.1 (ai_chat_alerts, Paket D1): a run of the server (queue, goal, scheduled task) that could not even start an
   * answer in a chat (limit, model not allowed, …): the hint in the chat list until the next answer starts. Failed
   * answers need no row (their status says it). A table of its own (safe to run again); goes with its chat.
   */ `
  CREATE TABLE IF NOT EXISTS ai_chat_alerts (
    chat_id TEXT PRIMARY KEY REFERENCES ai_chats(id) ON DELETE CASCADE,
    reason TEXT NOT NULL,
    message TEXT NOT NULL DEFAULT '',
    at TEXT NOT NULL
  );
  `,
  /*
   * 2.26 (course_progress, T5): the course view of a vault – each reader's own progress per lesson (done, the state of
   * the lesson's quizzes and cards). Never in the note: several people learn the same course.
   */
  `
  CREATE TABLE IF NOT EXISTS course_progress (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    vault_id TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    done_at TEXT,
    state_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, vault_id, path)
  );
  `,
  /*
   * 2.28 (course map, C): the central map of all courses – areas, the area of a course and the links between courses
   * ("to builds on from"). An end without a vault is a planned topic (title only). `origin`: the course whose learning
   * path (`course.path`) made the link (replaced when that path is set again); NULL for links made on the map.
   */
  `
  CREATE TABLE IF NOT EXISTS course_areas (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT 'violet',
    position INTEGER NOT NULL DEFAULT 0,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS course_nodes (
    vault_id TEXT PRIMARY KEY REFERENCES vaults(id) ON DELETE CASCADE,
    area_id TEXT REFERENCES course_areas(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS course_links (
    id TEXT PRIMARY KEY,
    from_vault TEXT REFERENCES vaults(id) ON DELETE CASCADE,
    from_title TEXT NOT NULL DEFAULT '',
    to_vault TEXT REFERENCES vaults(id) ON DELETE CASCADE,
    to_title TEXT NOT NULL DEFAULT '',
    why TEXT NOT NULL DEFAULT '',
    guide TEXT NOT NULL DEFAULT '',
    needs_json TEXT NOT NULL DEFAULT '[]',
    origin TEXT REFERENCES vaults(id) ON DELETE CASCADE,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS course_links_origin ON course_links(origin);
  CREATE TABLE IF NOT EXISTS course_path_imported (
    vault_id TEXT PRIMARY KEY REFERENCES vaults(id) ON DELETE CASCADE,
    at TEXT NOT NULL
  );
  `,
  /*
   * 2.28 (C-10): planned topics (link ends without a vault) in areas as well – keyed like the map's nodes
   * (`t:` + the title in lower case); a course made from the topic takes the area over.
   */
  `
  CREATE TABLE IF NOT EXISTS course_topic_areas (
    topic_key TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    area_id TEXT NOT NULL REFERENCES course_areas(id) ON DELETE CASCADE,
    updated_at TEXT NOT NULL
  );
  `,
  /*
   * 2.29 (course_learn, L-1/L-3): practice items of a reader (a quiz question or flash card of a lesson) in Leitner
   * boxes, and XP events (each counted once by its key; the streak is read from their days).
   */
  `
  CREATE TABLE IF NOT EXISTS course_review (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    vault_id TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    block TEXT NOT NULL,
    item TEXT NOT NULL,
    kind TEXT NOT NULL,
    box INTEGER NOT NULL DEFAULT 0,
    due_at TEXT NOT NULL,
    right_n INTEGER NOT NULL DEFAULT 0,
    wrong_n INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, vault_id, path, block, item)
  );
  CREATE INDEX IF NOT EXISTS course_review_due ON course_review(user_id, due_at);
  CREATE TABLE IF NOT EXISTS course_xp (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    vault_id TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    ref TEXT NOT NULL,
    xp INTEGER NOT NULL,
    day TEXT NOT NULL,
    at TEXT NOT NULL,
    PRIMARY KEY (user_id, vault_id, kind, ref)
  );
  CREATE INDEX IF NOT EXISTS course_xp_user ON course_xp(user_id, at);
  `,
  /*
   * 2.30 (course_targets, C): the target of a reader's fixed track – a course (`target_vault`) or a planned topic
   * (`target_title` alone). One per user; gone with the user and with the course. `skipped_json`: node keys of steps
   * the reader set aside.
   */
  `
  CREATE TABLE IF NOT EXISTS course_targets (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    target_vault TEXT REFERENCES vaults(id) ON DELETE CASCADE,
    target_title TEXT NOT NULL,
    skipped_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
  );
  `,
  /*
   * 2.30 (attachment_text, D): text read from the pictures of the vaults (OCR) – per picture its stamp (size and
   * mtime), content hash, engine and text; searched through attachment_fts (its own table: note_fts belongs to notes,
   * its sweeps and counts would take pictures for notes). Gone with the vault; FTS rows without a picture are swept.
   */
  `
  CREATE TABLE IF NOT EXISTS attachment_text (
    vault_id TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    stamp TEXT NOT NULL,
    hash TEXT NOT NULL,
    engine TEXT NOT NULL,
    text TEXT NOT NULL,
    failed INTEGER NOT NULL DEFAULT 0,
    fts_rowid INTEGER,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (vault_id, path)
  );
  CREATE INDEX IF NOT EXISTS attachment_text_hash ON attachment_text(vault_id, hash);
  CREATE VIRTUAL TABLE IF NOT EXISTS attachment_fts USING fts5(text, tokenize = 'unicode61 remove_diacritics 2');
  `,
  /*
   * 2.32 (ai_chat_memory, C): the memory per chat – 'inherit' follows the folder's switch (live), 'on'/'off' override
   * it. Existing chats inherit (the folder switch defaults to on: nothing changes for them).
   */
  `
  ALTER TABLE ai_chats ADD COLUMN memory_mode TEXT NOT NULL DEFAULT 'inherit';
  `,
  /*
   * 2.32 (ai_library_folders, D): folders in "Dateien" (per user, nested), the folder of each library file (NULL: the
   * root) and per user the library folder a chat folder files its chats' files into ("im eigenen Ordner"). A deleted
   * folder hands its files and subfolders to its parent (in code); the foreign keys only catch what is left.
   */
  `
  CREATE TABLE IF NOT EXISTS ai_library_folders (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    parent_id TEXT REFERENCES ai_library_folders(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ai_library_folders_user ON ai_library_folders(user_id, parent_id);
  ALTER TABLE ai_library ADD COLUMN folder_id TEXT REFERENCES ai_library_folders(id) ON DELETE SET NULL;
  CREATE INDEX IF NOT EXISTS ai_library_folder ON ai_library(folder_id);
  CREATE TABLE IF NOT EXISTS ai_library_folder_links (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    ai_folder_id TEXT NOT NULL REFERENCES ai_folders(id) ON DELETE CASCADE,
    library_folder_id TEXT NOT NULL REFERENCES ai_library_folders(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, ai_folder_id)
  );
  `,
  /*
   * 2.32 (notifications, E): what the bell lists per user (texts are keys with parameters, no chat contents), kept 30
   * days and at most 300 per user; `dedupe_key` keeps a notice from coming twice (the streak once a day). A scheduled
   * task may also report a successful run (`notify`).
   */
  `
  CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT,
    params_json TEXT NOT NULL DEFAULT '{}',
    link TEXT,
    dedupe_key TEXT,
    created_at TEXT NOT NULL,
    read_at TEXT
  );
  CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id, created_at);
  CREATE UNIQUE INDEX IF NOT EXISTS notifications_dedupe ON notifications(user_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
  ALTER TABLE ai_schedules ADD COLUMN notify INTEGER NOT NULL DEFAULT 0;
  `,
  /*
   * 2.32 (helpers, F): profiles of a user's helpers – the chat's model may hand a task to one (`ask_helper`). The model
   * is checked with the asker's rights at every call; the name is unique per user (written as "@Name"). Groups that
   * allowed every tool family as a list (the admin's "Auswahl" with all ticked) get the new family `subagent` too;
   * groups restricted on purpose stay as they are.
   */
  `
  CREATE TABLE IF NOT EXISTS ai_helpers (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    model_id TEXT NOT NULL,
    description TEXT NOT NULL,
    instructions TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS ai_helpers_name ON ai_helpers(user_id, name COLLATE NOCASE);
  UPDATE group_policies SET ai_tools_json = json_insert(ai_tools_json, '$[#]', 'subagent')
   WHERE ai_tools_json IS NOT NULL AND json_valid(ai_tools_json)
     AND NOT EXISTS (SELECT 1 FROM json_each(group_policies.ai_tools_json) WHERE value = 'subagent')
     AND (SELECT COUNT(DISTINCT value) FROM json_each(group_policies.ai_tools_json) WHERE value IN ('code', 'vault', 'vaultWrite', 'web', 'images', 'files', 'mcp', 'skills', 'ui', 'apps')) = 10;
  `,
  /* 2.32 (helpers, F-17): a helper's own icon (lucide name) and tone; null – the robot in teal. */
  `
  ALTER TABLE ai_helpers ADD COLUMN icon TEXT;
  ALTER TABLE ai_helpers ADD COLUMN color TEXT;
  `,
  /*
   * 2.35 (P1b, fork of a fork): every fork knows the first chat of its line (`root_chat_id`, the "Original" of the
   * bar even when a fork in between is deleted), its number among the forks of its source (`fork_seq`) and its place in
   * the tree (`fork_path`, "1.2" = second fork of the first fork). Old rows are filled from the source links (at most 32
   * levels); a line whose start is gone keeps NULL and the bar works as before.
   */
  `
  ALTER TABLE ai_chat_forks ADD COLUMN root_chat_id TEXT REFERENCES ai_chats(id) ON DELETE SET NULL;
  ALTER TABLE ai_chat_forks ADD COLUMN fork_seq INTEGER;
  ALTER TABLE ai_chat_forks ADD COLUMN fork_path TEXT;
  CREATE INDEX IF NOT EXISTS ai_chat_forks_root ON ai_chat_forks(root_chat_id);
  UPDATE ai_chat_forks SET fork_seq = (
    SELECT n FROM (SELECT chat_id, ROW_NUMBER() OVER (PARTITION BY source_chat_id ORDER BY created_at, rowid) AS n FROM ai_chat_forks) s
     WHERE s.chat_id = ai_chat_forks.chat_id
  ) WHERE fork_seq IS NULL;
  WITH RECURSIVE walk(chat_id, root, path, depth) AS (
    SELECT k.chat_id, k.source_chat_id, CAST(k.fork_seq AS TEXT), 1 FROM ai_chat_forks k
     WHERE k.source_chat_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ai_chat_forks p WHERE p.chat_id = k.source_chat_id)
    UNION ALL
    SELECT k.chat_id, w.root, w.path || '.' || k.fork_seq, w.depth + 1 FROM ai_chat_forks k JOIN walk w ON k.source_chat_id = w.chat_id WHERE w.depth < 32
  )
  UPDATE ai_chat_forks SET
    root_chat_id = (SELECT root FROM walk WHERE walk.chat_id = ai_chat_forks.chat_id),
    fork_path = (SELECT path FROM walk WHERE walk.chat_id = ai_chat_forks.chat_id)
   WHERE root_chat_id IS NULL;
  `,
  /*
   * 2.35 (P2): the plan of a model shows as a symbol in the picker (whose quota, through which client); "(Abo)" leaves
   * the names of the models of plan connections. The history (messages, usage) keeps what it recorded; the client drops
   * the ending when it shows it (`planlessName`).
   */
  `
  UPDATE ai_models SET display_name = rtrim(substr(display_name, 1, length(display_name) - 6))
   WHERE display_name LIKE '% (Abo)'
     AND connection_id IN (SELECT id FROM ai_connections WHERE type IN ('claude-code', 'antigravity', 'chatgpt'));
  `,
  /*
   * 2.36 (B): installed modules (docs/MODULES.md). `install_uid` is new per installation (an update keeps it),
   * `file_token` new per version (the folder below /data/modules/<id>/ and the secret part of its file address).
   * `access`: 'none' | 'all' | 'groups' (then module_groups). `pending`: an update asks for rights not yet granted –
   * the module stays off until the admin confirms. Storage goes with the module (no data left for a later module with
   * the same id, Sonnet R3-01).
   */
  `
  CREATE TABLE IF NOT EXISTS modules (
    id TEXT PRIMARY KEY,
    install_uid TEXT NOT NULL,
    file_token TEXT NOT NULL,
    version TEXT NOT NULL,
    manifest TEXT NOT NULL,
    size INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 0,
    pending INTEGER NOT NULL DEFAULT 1,
    access TEXT NOT NULL DEFAULT 'none',
    installed_at TEXT NOT NULL,
    installed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS module_groups (
    module_id TEXT NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
    group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    PRIMARY KEY (module_id, group_id)
  );
  CREATE TABLE IF NOT EXISTS module_grants (
    module_id TEXT NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
    permission TEXT NOT NULL,
    granted_at TEXT NOT NULL,
    granted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    PRIMARY KEY (module_id, permission)
  );
  CREATE TABLE IF NOT EXISTS module_storage (
    module_id TEXT NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (module_id, user_id, key)
  );
  CREATE INDEX IF NOT EXISTS module_storage_user ON module_storage(user_id);
  `,
  /*
   * 2.37: trusted modules and ed25519 signing keys.
   */
  `
  CREATE TABLE IF NOT EXISTS module_trusted_keys (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    public_key_pem TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    added_at TEXT NOT NULL,
    added_by TEXT REFERENCES users(id) ON DELETE SET NULL
  );
  ALTER TABLE modules ADD COLUMN signed_by TEXT;
  ALTER TABLE modules ADD COLUMN trusted INTEGER NOT NULL DEFAULT 0;
  `,
];

export type Row = Record<string, any>;

/**
 * SQL condition "`column` is the vault path `p` or lies below it". Case-sensitive like the paths on disk (LIKE is
 * ASCII case-insensitive: on Linux "notes/" and "Notes/" are different folders) and index-friendly. Every "p/…" sorts
 * strictly between "p/" and "p0" ('0' follows '/' in byte order, BINARY collation); nothing else does.
 */
export function underPath(column: string, p: string): [string, string[]] {
  return [`(${column} = ? OR (${column} > ? AND ${column} < ?))`, [p, p + '/', p + '0']];
}

export class Database {
  readonly raw: DatabaseSync;
  private cache = new Map<string, StatementSync>();

  /**
   * @param beforeMigration runs before migration `version` (1-based) is applied, e.g. to move data out of
   *   tables that the migration drops.
   */
  constructor(file: string, beforeMigration?: (version: number, db: Database) => void) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.raw = new DatabaseSync(file);
    this.raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
    this.migrate(beforeMigration);
  }

  private migrate(beforeMigration?: (version: number, db: Database) => void) {
    const current = (this.raw.prepare('PRAGMA user_version').get() as Row).user_version as number;
    for (let i = current; i < MIGRATIONS.length; i++) {
      // A fresh database runs all migrations at once; there is nothing to carry over then.
      if (current > 0) beforeMigration?.(i + 1, this);
      this.transaction(() => {
        this.raw.exec(this.rerunnable(MIGRATIONS[i]));
        this.raw.exec(`PRAGMA user_version = ${i + 1}`);
      });
    }
  }

  /**
   * 2.32: `ALTER TABLE t ADD COLUMN c …;` is left out when the column is there already, so a migration may run again
   * (tests reset `user_version`; everything else in the migrations is `IF NOT EXISTS`). A table made in the same
   * migration does not exist yet here: its ADD COLUMN stays.
   */
  private rerunnable(sql: string): string {
    return sql.replace(/ALTER TABLE (\w+) ADD COLUMN (\w+)[^;]*;/g, (stmt, table: string, column: string) =>
      (this.raw.prepare(`PRAGMA table_info(${table})`).all() as Row[]).some((c) => c.name === column) ? '' : stmt,
    );
  }

  private stmt(sql: string): StatementSync {
    let s = this.cache.get(sql);
    if (!s) {
      s = this.raw.prepare(sql);
      this.cache.set(sql, s);
    }
    return s;
  }

  get<T = Row>(sql: string, ...params: any[]): T | undefined {
    return this.stmt(sql).get(...params) as T | undefined;
  }

  all<T = Row>(sql: string, ...params: any[]): T[] {
    return this.stmt(sql).all(...params) as T[];
  }

  run(sql: string, ...params: any[]) {
    return this.stmt(sql).run(...params);
  }

  private depth = 0;
  transaction<T>(fn: () => T): T {
    // Nested calls join the outer transaction.
    if (this.depth > 0) return fn();
    this.raw.exec('BEGIN IMMEDIATE');
    this.depth++;
    try {
      const result = fn();
      this.raw.exec('COMMIT');
      return result;
    } catch (e) {
      this.raw.exec('ROLLBACK');
      throw e;
    } finally {
      this.depth--;
    }
  }

  close() {
    this.raw.close();
  }
}

export function now(): string {
  return new Date().toISOString();
}
