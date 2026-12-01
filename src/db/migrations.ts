/**
 * Migraciones en orden. Nunca editar una ya publicada: agregar una nueva al final.
 * La versión aplicada se guarda en PRAGMA user_version.
 */
const NOW = "(strftime('%Y-%m-%dT%H:%M:%fZ','now'))";

export const migrations: string[] = [
  // 1: conexiones, contactos y mensajes
  `
  CREATE TABLE connections (
    id                   TEXT PRIMARY KEY,
    name                 TEXT NOT NULL,
    enabled              INTEGER NOT NULL DEFAULT 1,
    status               TEXT NOT NULL DEFAULT 'stopped',
    self_lid             TEXT,
    self_phone           TEXT,
    last_online_at       TEXT,
    call_reject_message  TEXT,
    pause_default_min    INTEGER NOT NULL DEFAULT 1440,
    late_grace_min       INTEGER NOT NULL DEFAULT 60,
    quiet_start          TEXT,
    quiet_end            TEXT,
    timezone             TEXT NOT NULL DEFAULT 'America/Santiago',
    ai_enabled           INTEGER NOT NULL DEFAULT 0,
    ai_prompt            TEXT,
    receipt_account_json TEXT,
    created_at           TEXT NOT NULL DEFAULT ${NOW},
    updated_at           TEXT NOT NULL DEFAULT ${NOW}
  );

  CREATE TABLE contacts (
    id            INTEGER PRIMARY KEY,
    connection_id TEXT NOT NULL REFERENCES connections(id),
    lid           TEXT,
    phone         TEXT,
    name          TEXT,
    created_at    TEXT NOT NULL DEFAULT ${NOW},
    updated_at    TEXT NOT NULL DEFAULT ${NOW},
    CHECK (lid IS NOT NULL OR phone IS NOT NULL)
  );
  CREATE UNIQUE INDEX contacts_lid   ON contacts(connection_id, lid)   WHERE lid IS NOT NULL;
  CREATE UNIQUE INDEX contacts_phone ON contacts(connection_id, phone) WHERE phone IS NOT NULL;

  CREATE TABLE messages (
    id            INTEGER PRIMARY KEY,
    connection_id TEXT NOT NULL REFERENCES connections(id),
    contact_id    INTEGER NOT NULL REFERENCES contacts(id),
    wa_message_id TEXT NOT NULL,
    direction     TEXT NOT NULL CHECK (direction IN ('in', 'out')),
    type          TEXT NOT NULL,
    body          TEXT,
    media_path    TEXT,
    sent_by       TEXT NOT NULL CHECK (sent_by IN ('contact', 'flow', 'ai', 'human', 'system')),
    offline       INTEGER NOT NULL DEFAULT 0,
    wa_timestamp  TEXT NOT NULL,
    created_at    TEXT NOT NULL DEFAULT ${NOW},
    UNIQUE (connection_id, wa_message_id)
  );
  CREATE INDEX messages_contact ON messages(connection_id, contact_id, wa_timestamp);
  `,
];
