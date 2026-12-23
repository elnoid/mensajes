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

  // 2: motor de flujo (flujos versionados, ejecuciones, jobs, eventos, estado del chat, etiquetas, comandos)
  `
  CREATE TABLE flows (
    id              INTEGER PRIMARY KEY,
    connection_id   TEXT NOT NULL REFERENCES connections(id),
    name            TEXT NOT NULL,
    version         INTEGER NOT NULL,
    definition_json TEXT NOT NULL,
    hash            TEXT NOT NULL,
    active          INTEGER NOT NULL DEFAULT 1,
    created_at      TEXT NOT NULL DEFAULT ${NOW},
    UNIQUE (connection_id, name, version)
  );

  CREATE TABLE flow_runs (
    id            INTEGER PRIMARY KEY,
    connection_id TEXT NOT NULL REFERENCES connections(id),
    contact_id    INTEGER NOT NULL REFERENCES contacts(id),
    flow_id       INTEGER NOT NULL REFERENCES flows(id),
    flow_version  INTEGER NOT NULL,
    current_sequence TEXT,
    current_step  TEXT,
    status        TEXT NOT NULL CHECK (status IN
                    ('running', 'waiting_reply', 'waiting_payment', 'asking_when',
                     'paid', 'lost', 'completed', 'cancelled')),
    end_reason    TEXT,
    started_at    TEXT NOT NULL DEFAULT ${NOW},
    ended_at      TEXT
  );
  CREATE UNIQUE INDEX flow_runs_active ON flow_runs(connection_id, contact_id)
    WHERE status IN ('running', 'waiting_reply', 'waiting_payment', 'asking_when');

  CREATE TABLE scheduled_jobs (
    id            INTEGER PRIMARY KEY,
    connection_id TEXT NOT NULL REFERENCES connections(id),
    contact_id    INTEGER NOT NULL REFERENCES contacts(id),
    flow_run_id   INTEGER REFERENCES flow_runs(id),
    kind          TEXT NOT NULL CHECK (kind IN ('step', 'wait_timeout', 'followup', 'reminder')),
    step_id       TEXT,
    run_at        TEXT NOT NULL,
    quiet_policy  TEXT NOT NULL CHECK (quiet_policy IN ('always', 'defer', 'exact')),
    payload_json  TEXT NOT NULL DEFAULT '{}',
    status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN
                    ('pending', 'running', 'done', 'cancelled', 'discarded', 'expired', 'failed')),
    attempts      INTEGER NOT NULL DEFAULT 0,
    last_error    TEXT,
    dedupe_key    TEXT NOT NULL,
    created_at    TEXT NOT NULL DEFAULT ${NOW},
    updated_at    TEXT NOT NULL DEFAULT ${NOW},
    UNIQUE (connection_id, dedupe_key)
  );
  CREATE INDEX scheduled_jobs_due ON scheduled_jobs(status, run_at);

  CREATE TABLE flow_events (
    id            INTEGER PRIMARY KEY,
    connection_id TEXT NOT NULL REFERENCES connections(id),
    contact_id    INTEGER REFERENCES contacts(id),
    flow_run_id   INTEGER REFERENCES flow_runs(id),
    step_id       TEXT,
    event         TEXT NOT NULL,
    detail_json   TEXT,
    created_at    TEXT NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX flow_events_run ON flow_events(connection_id, flow_run_id);

  CREATE TABLE chat_state (
    connection_id TEXT NOT NULL REFERENCES connections(id),
    contact_id    INTEGER NOT NULL REFERENCES contacts(id),
    paused_until  TEXT,
    paused_by     TEXT,
    updated_at    TEXT NOT NULL DEFAULT ${NOW},
    PRIMARY KEY (connection_id, contact_id)
  );

  CREATE TABLE tags (
    id            INTEGER PRIMARY KEY,
    connection_id TEXT NOT NULL REFERENCES connections(id),
    name          TEXT NOT NULL,
    UNIQUE (connection_id, name)
  );

  CREATE TABLE contact_tags (
    connection_id TEXT NOT NULL REFERENCES connections(id),
    contact_id    INTEGER NOT NULL REFERENCES contacts(id),
    tag_id        INTEGER NOT NULL REFERENCES tags(id),
    created_at    TEXT NOT NULL DEFAULT ${NOW},
    PRIMARY KEY (connection_id, contact_id, tag_id)
  );

  CREATE TABLE pending_commands (
    connection_id TEXT PRIMARY KEY REFERENCES connections(id),
    command       TEXT NOT NULL,
    options_json  TEXT NOT NULL,
    expires_at    TEXT NOT NULL
  );
  `,

  // 3: IA (llamadas y costos, pagos leídos de comprobantes) y job ai_reply
  `
  CREATE TABLE ai_calls (
    id                 INTEGER PRIMARY KEY,
    connection_id      TEXT NOT NULL REFERENCES connections(id),
    contact_id         INTEGER REFERENCES contacts(id),
    kind               TEXT NOT NULL,
    model              TEXT NOT NULL,
    input_tokens       INTEGER NOT NULL DEFAULT 0,
    output_tokens      INTEGER NOT NULL DEFAULT 0,
    cache_read_tokens  INTEGER NOT NULL DEFAULT 0,
    cache_write_tokens INTEGER NOT NULL DEFAULT 0,
    cost_usd           REAL NOT NULL DEFAULT 0,
    outcome            TEXT NOT NULL CHECK (outcome IN ('ok', 'refusal', 'invalid', 'error')),
    error              TEXT,
    created_at         TEXT NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX ai_calls_contact ON ai_calls(connection_id, contact_id, kind, created_at);

  CREATE TABLE payments (
    id               INTEGER PRIMARY KEY,
    connection_id    TEXT NOT NULL REFERENCES connections(id),
    contact_id       INTEGER NOT NULL REFERENCES contacts(id),
    flow_run_id      INTEGER REFERENCES flow_runs(id),
    wa_message_id    TEXT NOT NULL,
    amount           INTEGER,
    recipient_rut    TEXT,
    recipient_name   TEXT,
    bank             TEXT,
    operation_number TEXT,
    receipt_date     TEXT,
    recipient_match  TEXT,
    status           TEXT NOT NULL CHECK (status IN ('valid', 'doubtful', 'not_receipt')),
    reason           TEXT,
    raw_json         TEXT,
    created_at       TEXT NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX payments_contact ON payments(connection_id, contact_id);
  CREATE INDEX payments_operation ON payments(connection_id, operation_number) WHERE operation_number IS NOT NULL;

  CREATE TABLE scheduled_jobs_v3 (
    id            INTEGER PRIMARY KEY,
    connection_id TEXT NOT NULL REFERENCES connections(id),
    contact_id    INTEGER NOT NULL REFERENCES contacts(id),
    flow_run_id   INTEGER REFERENCES flow_runs(id),
    kind          TEXT NOT NULL CHECK (kind IN ('step', 'wait_timeout', 'followup', 'reminder', 'ai_reply')),
    step_id       TEXT,
    run_at        TEXT NOT NULL,
    quiet_policy  TEXT NOT NULL CHECK (quiet_policy IN ('always', 'defer', 'exact')),
    payload_json  TEXT NOT NULL DEFAULT '{}',
    status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN
                    ('pending', 'running', 'done', 'cancelled', 'discarded', 'expired', 'failed')),
    attempts      INTEGER NOT NULL DEFAULT 0,
    last_error    TEXT,
    dedupe_key    TEXT NOT NULL,
    created_at    TEXT NOT NULL DEFAULT ${NOW},
    updated_at    TEXT NOT NULL DEFAULT ${NOW},
    UNIQUE (connection_id, dedupe_key)
  );
  INSERT INTO scheduled_jobs_v3 SELECT * FROM scheduled_jobs;
  DROP TABLE scheduled_jobs;
  ALTER TABLE scheduled_jobs_v3 RENAME TO scheduled_jobs;
  CREATE INDEX scheduled_jobs_due ON scheduled_jobs(status, run_at);
  `,

  // 4: panel web (usuarios con aprobación, acceso por conexión, sesiones, intentos, auditoría) y origen de cada versión de flujo
  `
  CREATE TABLE panel_users (
    id              INTEGER PRIMARY KEY,
    username        TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name            TEXT NOT NULL,
    password_hash   TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'disabled')),
    all_connections INTEGER NOT NULL DEFAULT 0,
    request_note    TEXT,
    approved_by     INTEGER REFERENCES panel_users(id),
    approved_at     TEXT,
    last_login_at   TEXT,
    created_at      TEXT NOT NULL DEFAULT ${NOW}
  );

  CREATE TABLE user_connections (
    user_id       INTEGER NOT NULL REFERENCES panel_users(id) ON DELETE CASCADE,
    connection_id TEXT NOT NULL REFERENCES connections(id),
    PRIMARY KEY (user_id, connection_id)
  );

  CREATE TABLE panel_sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES panel_users(id) ON DELETE CASCADE,
    csrf_token TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE INDEX panel_sessions_user ON panel_sessions(user_id);

  CREATE TABLE auth_attempts (
    id         INTEGER PRIMARY KEY,
    kind       TEXT NOT NULL CHECK (kind IN ('login_failed', 'signup')),
    username   TEXT,
    ip         TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX auth_attempts_recent ON auth_attempts(kind, created_at);

  CREATE TABLE panel_audit (
    id            INTEGER PRIMARY KEY,
    user_id       INTEGER REFERENCES panel_users(id) ON DELETE SET NULL,
    connection_id TEXT REFERENCES connections(id),
    action        TEXT NOT NULL,
    detail_json   TEXT,
    created_at    TEXT NOT NULL
  );

  ALTER TABLE flows ADD COLUMN source TEXT NOT NULL DEFAULT 'archivo' CHECK (source IN ('archivo', 'panel'));
  ALTER TABLE flows ADD COLUMN created_by INTEGER REFERENCES panel_users(id);
  `,
  // 5: cada cuenta es dueña de sus números (máx. 5 por defecto) y rol administradora (antes "todas las conexiones").
  // Un número que veía una sola cuenta normal pasa a ser suyo; el resto queda sin dueña (solo lo ve la administradora).
  `
  ALTER TABLE panel_users RENAME COLUMN all_connections TO is_admin;
  ALTER TABLE panel_users ADD COLUMN max_connections INTEGER NOT NULL DEFAULT 5;
  ALTER TABLE connections ADD COLUMN owner_id INTEGER REFERENCES panel_users(id) ON DELETE SET NULL;

  UPDATE connections SET owner_id = (
    SELECT MIN(uc.user_id) FROM user_connections uc JOIN panel_users u ON u.id = uc.user_id
    WHERE uc.connection_id = connections.id AND u.is_admin = 0
  )
  WHERE (
    SELECT COUNT(*) FROM user_connections uc JOIN panel_users u ON u.id = uc.user_id
    WHERE uc.connection_id = connections.id AND u.is_admin = 0
  ) = 1;

  DROP TABLE user_connections;
  CREATE INDEX connections_owner ON connections(owner_id);
  `,
  // 6: números eliminados desde el panel: dejan de verse y de contar para el tope, pero sus datos quedan para el historial.
  `
  ALTER TABLE connections ADD COLUMN archived_at TEXT;
  `,
  // 7: los flujos son de la cuenta (owner_id = dueña del número; null = números sin dueña) y cada uno
  // elige en qué números funciona (flow_targets). Se conservan ids, versiones e historial. Si una misma
  // cuenta tenía un flujo con el mismo nombre en varios números, el primero conserva el nombre y los
  // demás pasan a "<nombre>_<número>".
  `
  CREATE TEMP TABLE flow_names_v7 AS
    SELECT f.connection_id, f.name AS old_name, c.owner_id,
      CASE WHEN f.connection_id = (
          SELECT MIN(f2.connection_id) FROM flows f2 JOIN connections c2 ON c2.id = f2.connection_id
          WHERE f2.name = f.name AND c2.owner_id IS c.owner_id)
        THEN f.name ELSE f.name || '_' || replace(f.connection_id, '-', '_') END AS new_name
    FROM flows f JOIN connections c ON c.id = f.connection_id
    GROUP BY f.connection_id, f.name;

  CREATE TABLE flows_v7 (
    id              INTEGER PRIMARY KEY,
    owner_id        INTEGER REFERENCES panel_users(id),
    name            TEXT NOT NULL,
    version         INTEGER NOT NULL,
    definition_json TEXT NOT NULL,
    hash            TEXT NOT NULL,
    active          INTEGER NOT NULL DEFAULT 1,
    created_at      TEXT NOT NULL DEFAULT ${NOW},
    source          TEXT NOT NULL DEFAULT 'archivo' CHECK (source IN ('archivo', 'panel')),
    created_by      INTEGER REFERENCES panel_users(id)
  );
  INSERT INTO flows_v7 (id, owner_id, name, version, definition_json, hash, active, created_at, source, created_by)
    SELECT f.id, n.owner_id, n.new_name, f.version,
      CASE WHEN n.new_name = f.name THEN f.definition_json ELSE json_set(f.definition_json, '$.name', n.new_name) END,
      f.hash, f.active, f.created_at, f.source, f.created_by
    FROM flows f JOIN flow_names_v7 n ON n.connection_id = f.connection_id AND n.old_name = f.name;

  CREATE TABLE flow_targets (
    owner_id      INTEGER REFERENCES panel_users(id),
    flow_name     TEXT NOT NULL,
    connection_id TEXT NOT NULL REFERENCES connections(id)
  );
  INSERT INTO flow_targets (owner_id, flow_name, connection_id) SELECT owner_id, new_name, connection_id FROM flow_names_v7;

  DROP TABLE flows;
  ALTER TABLE flows_v7 RENAME TO flows;
  CREATE UNIQUE INDEX flows_owner_name_version ON flows(COALESCE(owner_id, 0), name, version);
  CREATE UNIQUE INDEX flow_targets_unique ON flow_targets(COALESCE(owner_id, 0), flow_name, connection_id);
  CREATE INDEX flow_targets_connection ON flow_targets(connection_id);
  DROP TABLE flow_names_v7;
  `,
  // 8: IA de la cuenta. Contextos versionados como los flujos (flow_name null = contexto general de la
  // cuenta; owner_id null = números sin dueña), encendido y límite por cuenta (ai_settings), en qué
  // números funciona (connections.ai_enabled, que ya existía), marca de que el "ia" de config.json ya se
  // importó, y permiso de la administradora para que cada cuenta use la IA.
  `
  CREATE TABLE ai_contexts (
    id         INTEGER PRIMARY KEY,
    owner_id   INTEGER REFERENCES panel_users(id),
    flow_name  TEXT,
    version    INTEGER NOT NULL,
    text       TEXT NOT NULL,
    hash       TEXT NOT NULL,
    active     INTEGER NOT NULL DEFAULT 1,
    source     TEXT NOT NULL CHECK (source IN ('archivo', 'panel')),
    created_by INTEGER REFERENCES panel_users(id),
    created_at TEXT NOT NULL DEFAULT ${NOW}
  );
  CREATE UNIQUE INDEX ai_contexts_owner_flow_version ON ai_contexts(COALESCE(owner_id, 0), COALESCE(flow_name, ''), version);

  CREATE TABLE ai_settings (
    id          INTEGER PRIMARY KEY,
    owner_id    INTEGER REFERENCES panel_users(id),
    enabled     INTEGER NOT NULL DEFAULT 0,
    daily_limit INTEGER NOT NULL DEFAULT 20 CHECK (daily_limit BETWEEN 1 AND 500),
    updated_at  TEXT NOT NULL DEFAULT ${NOW},
    updated_by  INTEGER REFERENCES panel_users(id)
  );
  CREATE UNIQUE INDEX ai_settings_owner ON ai_settings(COALESCE(owner_id, 0));

  ALTER TABLE connections ADD COLUMN ai_config_imported_at TEXT;
  ALTER TABLE panel_users ADD COLUMN ai_allowed INTEGER NOT NULL DEFAULT 1;
  `,
  // 9: en qué momentos del flujo responde la IA. Por defecto responde en todos: cada fila es un momento
  // apagado por la cuenta (flow_name null + stage 'sin_flujo' = clientas que no van en ningún flujo).
  `
  CREATE TABLE ai_stages_off (
    owner_id  INTEGER REFERENCES panel_users(id),
    flow_name TEXT,
    stage     TEXT NOT NULL
  );
  CREATE UNIQUE INDEX ai_stages_off_unique ON ai_stages_off(COALESCE(owner_id, 0), COALESCE(flow_name, ''), stage);
  `,
  // 10: la IA vive dentro de cada flujo (pedido del 2026-12-14): cada flujo tiene su propio prompt y ya
  // no hay contexto general ni encendido por cuenta o por número. Cada flujo sin prompt propio recibe
  // una copia del contexto general activo de su cuenta (lo que usaba hasta hoy); el contexto general
  // queda guardado, sin uso. Una cuenta con la IA apagada pasa a tener apagados todos los momentos de
  // sus flujos; los números se marcan todos (la IA funciona donde funciona el flujo).
  `
  INSERT INTO ai_contexts (owner_id, flow_name, version, text, hash, active, source, created_by, created_at)
    SELECT f.owner_id, f.name,
      COALESCE((SELECT MAX(x.version) FROM ai_contexts x WHERE x.owner_id IS f.owner_id AND x.flow_name = f.name), 0) + 1,
      g.text, g.hash, 1, g.source, g.created_by, g.created_at
    FROM (SELECT DISTINCT owner_id, name FROM flows) f
    JOIN ai_contexts g ON g.owner_id IS f.owner_id AND g.flow_name IS NULL AND g.active = 1
    WHERE NOT EXISTS (SELECT 1 FROM ai_contexts o WHERE o.owner_id IS f.owner_id AND o.flow_name = f.name AND o.active = 1);

  INSERT OR IGNORE INTO ai_stages_off (owner_id, flow_name, stage)
    SELECT f.owner_id, f.name, s.stage
    FROM (SELECT DISTINCT owner_id, name FROM flows) f
    JOIN ai_settings a ON a.owner_id IS f.owner_id AND a.enabled = 0
    CROSS JOIN (SELECT 'waiting_reply' AS stage UNION ALL SELECT 'waiting_payment' UNION ALL SELECT 'asking_when'
      UNION ALL SELECT 'paid' UNION ALL SELECT 'lost' UNION ALL SELECT 'completed' UNION ALL SELECT 'cancelled') s;
  UPDATE ai_settings SET enabled = 1;
  UPDATE connections SET ai_enabled = 1;
  DELETE FROM ai_stages_off WHERE stage = 'sin_flujo';
  `,
  // 11: meta del día de cada cuenta en el Resumen de ventas (owner null = números sin dueña): un monto
  // en pesos, una cantidad de ventas o un ROAS mínimo (este último se mide con el gasto de Meta Ads).
  `
  CREATE TABLE sales_goals (
    id         INTEGER PRIMARY KEY,
    owner_id   INTEGER REFERENCES panel_users(id),
    kind       TEXT NOT NULL CHECK (kind IN ('monto', 'ventas', 'roas')),
    value      REAL NOT NULL CHECK (value > 0),
    updated_at TEXT NOT NULL DEFAULT ${NOW},
    updated_by INTEGER REFERENCES panel_users(id)
  );
  CREATE UNIQUE INDEX sales_goals_owner ON sales_goals(COALESCE(owner_id, 0));
  `,
  // 12: gasto de Meta Ads leído de la Graph API, por cuenta del panel, cuenta publicitaria, día y anuncio
  // (en la moneda de la cuenta publicitaria). ad_spend_days marca los días ya consultados, aunque no
  // hayan tenido gasto, para no volver a pedirlos.
  `
  CREATE TABLE ad_spend (
    owner_id      INTEGER REFERENCES panel_users(id),
    ad_account    TEXT NOT NULL,
    day           TEXT NOT NULL,
    ad_id         TEXT NOT NULL,
    ad_name       TEXT,
    campaign_id   TEXT,
    campaign_name TEXT,
    spend         REAL NOT NULL
  );
  CREATE UNIQUE INDEX ad_spend_unique ON ad_spend(COALESCE(owner_id, 0), ad_account, day, ad_id);

  CREATE TABLE ad_spend_days (
    owner_id   INTEGER REFERENCES panel_users(id),
    ad_account TEXT NOT NULL,
    day        TEXT NOT NULL,
    fetched_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX ad_spend_days_unique ON ad_spend_days(COALESCE(owner_id, 0), ad_account, day);
  `,
  // 13: anuncio de Meta del que llegó cada clienta (mensajes de «Click to WhatsApp»): con él el Resumen
  // reparte las ventas por anuncio y calcula el ROAS de cada uno. Se guarda desde esta versión; las
  // clientas anteriores quedan «sin anuncio».
  `
  CREATE TABLE ad_referrals (
    id            INTEGER PRIMARY KEY,
    connection_id TEXT NOT NULL REFERENCES connections(id),
    contact_id    INTEGER NOT NULL REFERENCES contacts(id),
    wa_message_id TEXT NOT NULL,
    ad_id         TEXT NOT NULL,
    ad_title      TEXT,
    source_url    TEXT,
    ctwa_clid     TEXT,
    at            TEXT NOT NULL
  );
  CREATE UNIQUE INDEX ad_referrals_message ON ad_referrals(connection_id, wa_message_id);
  CREATE INDEX ad_referrals_contact ON ad_referrals(connection_id, contact_id, at);
  CREATE INDEX ad_referrals_at ON ad_referrals(connection_id, at);
  `,
  // 14: avisos del bot que se muestran en el panel (pedido del 2026-12-21, API oficial: no tiene chat «Yo»).
  // Los números por QR también los guardan aquí, además de mandarlos al chat «Yo». Iba a ser la 11, pero esa
  // quedó para sales_goals al juntar la rama del Resumen de ventas; IF NOT EXISTS por si alguna base la tuvo.
  `
  CREATE TABLE IF NOT EXISTS panel_notices (
    id            INTEGER PRIMARY KEY,
    connection_id TEXT NOT NULL REFERENCES connections(id),
    text          TEXT NOT NULL,
    created_at    TEXT NOT NULL,
    read_at       TEXT
  );
  CREATE INDEX IF NOT EXISTS panel_notices_conn ON panel_notices(connection_id, read_at, id);
  `,
  // 15: bandeja de Chats (pedido del 2026-12-22): hasta qué mensaje se leyó cada chat, «no requiere respuesta»,
  // nota privada, estado de entrega de lo enviado (enviado/entregado/leído/falló), nombre de los documentos
  // recibidos y respuestas rápidas de cada número. Lo que ya había queda como leído.
  `
  ALTER TABLE chat_state ADD COLUMN read_message_id INTEGER;
  ALTER TABLE chat_state ADD COLUMN handled_at TEXT;
  ALTER TABLE chat_state ADD COLUMN note TEXT;
  ALTER TABLE messages ADD COLUMN status TEXT;
  ALTER TABLE messages ADD COLUMN status_detail TEXT;
  ALTER TABLE messages ADD COLUMN file_name TEXT;
  INSERT INTO chat_state (connection_id, contact_id, read_message_id)
    SELECT connection_id, contact_id, MAX(id) FROM messages WHERE true GROUP BY connection_id, contact_id
    ON CONFLICT (connection_id, contact_id) DO UPDATE SET read_message_id = excluded.read_message_id;
  CREATE INDEX messages_inbox ON messages(connection_id, contact_id, direction, wa_timestamp, type, sent_by);
  CREATE INDEX flow_events_contact ON flow_events(connection_id, contact_id, event);
  CREATE TABLE quick_replies (
    id            INTEGER PRIMARY KEY,
    connection_id TEXT NOT NULL REFERENCES connections(id),
    title         TEXT NOT NULL,
    text          TEXT NOT NULL,
    created_at    TEXT NOT NULL,
    UNIQUE (connection_id, title)
  );
  `,
  // 16: notificaciones en el teléfono (pedido del 2026-12-22): teléfonos suscritos (atados a su sesión: al salir se
  // borran), qué quiere recibir cada cuenta y qué se envió ya (para no repetir tras un reinicio).
  `
  CREATE TABLE IF NOT EXISTS push_subscriptions (
    id           INTEGER PRIMARY KEY,
    user_id      INTEGER NOT NULL REFERENCES panel_users(id) ON DELETE CASCADE,
    session_hash TEXT NOT NULL REFERENCES panel_sessions(token_hash) ON DELETE CASCADE,
    endpoint     TEXT NOT NULL UNIQUE,
    p256dh       TEXT NOT NULL,
    auth         TEXT NOT NULL,
    subject      TEXT NOT NULL,
    created_at   TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS push_subscriptions_session ON push_subscriptions(session_hash);
  CREATE TABLE IF NOT EXISTS push_prefs (
    user_id    INTEGER PRIMARY KEY REFERENCES panel_users(id) ON DELETE CASCADE,
    kinds_off  TEXT NOT NULL,
    hide_names INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS push_sent (
    user_id       INTEGER NOT NULL REFERENCES panel_users(id) ON DELETE CASCADE,
    connection_id TEXT NOT NULL REFERENCES connections(id),
    key           TEXT NOT NULL,
    created_at    TEXT NOT NULL,
    PRIMARY KEY (user_id, key)
  ) WITHOUT ROWID;
  `,
  // 17: valor en pesos de otras monedas por día (gasto de Meta Ads en dólares, pedido del 2026-12-22). Es un dato
  // público, igual para todas las cuentas: sin dueña ni connection_id. fx_checks: cuándo se buscó cada año.
  `
  CREATE TABLE IF NOT EXISTS fx_rates (
    currency TEXT NOT NULL,
    day      TEXT NOT NULL,
    clp      REAL NOT NULL,
    source   TEXT NOT NULL CHECK (source IN ('banco', 'respaldo')),
    PRIMARY KEY (currency, day)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS fx_checks (
    currency   TEXT NOT NULL,
    year       INTEGER NOT NULL,
    checked_at TEXT NOT NULL,
    ok         INTEGER NOT NULL,
    PRIMARY KEY (currency, year)
  ) WITHOUT ROWID;
  `,
  // 18: se quita el recordatorio de pago («¿Cuándo te acomoda que te lo recuerde?», pedido del 2026-12-22): los flujos
  // guardados pierden esos textos (sin_recordatorio y sha256: src/db/functions.ts), las clientas a las que se les
  // preguntó cuándo vuelven a «esperando aporte» y los recordatorios agendados se cancelan.
  `
  UPDATE flows SET definition_json = sin_recordatorio(definition_json), hash = sha256(sin_recordatorio(definition_json))
    WHERE sin_recordatorio(definition_json) <> definition_json;
  UPDATE flow_runs SET status = 'waiting_payment' WHERE status = 'asking_when';
  UPDATE scheduled_jobs SET status = 'cancelled', updated_at = ${NOW} WHERE kind = 'reminder' AND status IN ('pending', 'running');
  DELETE FROM ai_stages_off WHERE stage = 'asking_when';
  `,
  // 19: MCP (Claude usa Aló en nombre de una cuenta, pedido del 2026-12-23): programas registrados, permisos que dio
  // cada cuenta (en qué MCP y si puede hacer cambios), códigos de un uso y tokens. De códigos y tokens, solo el hash.
  // Son de la cuenta, no de un número: sin connection_id.
  `
  CREATE TABLE IF NOT EXISTS mcp_clients (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    redirect_json TEXT NOT NULL,
    used          INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS mcp_grants (
    id           INTEGER PRIMARY KEY,
    user_id      INTEGER NOT NULL REFERENCES panel_users(id) ON DELETE CASCADE,
    client_id    TEXT NOT NULL REFERENCES mcp_clients(id) ON DELETE CASCADE,
    kind         TEXT NOT NULL CHECK (kind IN ('cliente', 'admin')),
    can_write    INTEGER NOT NULL,
    created_at   TEXT NOT NULL,
    last_used_at TEXT,
    UNIQUE (user_id, client_id, kind)
  );
  CREATE TABLE IF NOT EXISTS mcp_codes (
    code_hash    TEXT PRIMARY KEY,
    user_id      INTEGER NOT NULL REFERENCES panel_users(id) ON DELETE CASCADE,
    client_id    TEXT NOT NULL REFERENCES mcp_clients(id) ON DELETE CASCADE,
    kind         TEXT NOT NULL CHECK (kind IN ('cliente', 'admin')),
    can_write    INTEGER NOT NULL,
    redirect_uri TEXT NOT NULL,
    challenge    TEXT NOT NULL,
    grant_id     INTEGER REFERENCES mcp_grants(id) ON DELETE CASCADE,
    expires_at   TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS mcp_tokens (
    token_hash TEXT PRIMARY KEY,
    grant_id   INTEGER NOT NULL REFERENCES mcp_grants(id) ON DELETE CASCADE,
    type       TEXT NOT NULL CHECK (type IN ('access', 'refresh')),
    used_at    TEXT,
    expires_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS mcp_tokens_grant ON mcp_tokens(grant_id);
  `,
];
