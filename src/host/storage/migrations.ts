import type Database from 'better-sqlite3'

interface Migration {
  version: number
  name: string
  sql?: string
  apply?: (db: Database.Database) => void
}

const migrations: Migration[] = [
  {
    version: 1,
    name: 'initial-schema',
    sql: `
      CREATE TABLE IF NOT EXISTS creations (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL CHECK(type IN ('article','image','title','marketing','xiaohongshu','video-placeholder')),
        title TEXT NOT NULL DEFAULT '',
        summary TEXT NOT NULL DEFAULT '',
        body_md TEXT NOT NULL DEFAULT '',
        body_html TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','queued','archived')),
        template_id TEXT,
        model_id TEXT,
        prompt TEXT NOT NULL DEFAULT '',
        params_json TEXT NOT NULL DEFAULT '{}',
        source TEXT NOT NULL DEFAULT 'user' CHECK(source IN ('user','ai')),
        is_favorite INTEGER NOT NULL DEFAULT 0 CHECK(is_favorite IN (0, 1)),
        deleted_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_creations_type_time ON creations(type, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_creations_status_time ON creations(status, updated_at DESC);

      CREATE TABLE IF NOT EXISTS creation_revisions (
        id TEXT PRIMARY KEY,
        creation_id TEXT NOT NULL REFERENCES creations(id) ON DELETE CASCADE,
        revision_no INTEGER NOT NULL,
        body_md TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(creation_id, revision_no)
      );

      CREATE TABLE IF NOT EXISTS assets (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK(kind IN ('image','file','prompt','document')),
        name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        relative_path TEXT NOT NULL DEFAULT '',
        size_bytes INTEGER NOT NULL DEFAULT 0,
        width INTEGER,
        height INTEGER,
        tags_json TEXT NOT NULL DEFAULT '[]',
        source_creation_id TEXT REFERENCES creations(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        deleted_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_assets_kind_time ON assets(kind, created_at DESC);

      CREATE TABLE IF NOT EXISTS templates (
        id TEXT PRIMARY KEY,
        category TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        cover_asset_id TEXT,
        prompt_template TEXT NOT NULL,
        fields_json TEXT NOT NULL DEFAULT '[]',
        is_builtin INTEGER NOT NULL DEFAULT 0 CHECK(is_builtin IN (0, 1)),
        version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_templates_category ON templates(category);

      CREATE TABLE IF NOT EXISTS inspirations (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        prompt_template TEXT NOT NULL,
        category TEXT NOT NULL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        cover_asset_id TEXT,
        is_builtin INTEGER NOT NULL DEFAULT 0 CHECK(is_builtin IN (0, 1)),
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        client_request_id TEXT UNIQUE,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        creation_id TEXT REFERENCES creations(id) ON DELETE SET NULL,
        model_id TEXT,
        error_code TEXT,
        error_message TEXT,
        input_json TEXT NOT NULL DEFAULT '{}',
        result_json TEXT NOT NULL DEFAULT '{}',
        started_at TEXT,
        finished_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status, created_at DESC);

      CREATE TABLE IF NOT EXISTS usage_records (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        provider TEXT,
        model_id TEXT,
        input_tokens INTEGER,
        output_tokens INTEGER,
        reported_cost REAL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS publish_items (
        id TEXT PRIMARY KEY,
        creation_id TEXT NOT NULL REFERENCES creations(id) ON DELETE CASCADE,
        platform TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft',
        export_path TEXT,
        external_url TEXT,
        exported_at TEXT,
        published_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 2,
    name: 'creation-cover-asset',
    sql: `
      ALTER TABLE creations ADD COLUMN cover_asset_id TEXT;
      CREATE INDEX IF NOT EXISTS idx_creations_cover_asset ON creations(cover_asset_id);
    `,
  },
  {
    version: 3,
    name: 'tags-on-creations',
    sql: `
      ALTER TABLE creations ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]';
    `,
  },
  {
    version: 4,
    name: 'graphic-session',
    sql: `
      CREATE TABLE IF NOT EXISTS graphic_sessions (
        id TEXT PRIMARY KEY,
        source_text TEXT NOT NULL DEFAULT '',
        topic TEXT NOT NULL DEFAULT '',
        page_count INTEGER NOT NULL DEFAULT 4,
        text_pick TEXT NOT NULL DEFAULT '',
        image_pick TEXT NOT NULL DEFAULT '',
        storyboard_json TEXT,
        pages_json TEXT NOT NULL DEFAULT '[]',
        session_id TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 5,
    name: 'task-client-request-id',
    apply: (db) => {
      const columns = db.pragma('table_info(tasks)') as Array<{ name: string }>
      if (!columns.some((column) => column.name === 'client_request_id')) {
        db.exec('ALTER TABLE tasks ADD COLUMN client_request_id TEXT')
      }
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_client_request_id ON tasks(client_request_id)')
    },
  },
  {
    version: 6,
    name: 'persistent-generation-queue',
    apply: (db) => {
      const columns = db.pragma('table_info(tasks)') as Array<{ name: string }>
      const addColumn = (name: string, sql: string) => {
        if (!columns.some((column) => column.name === name)) db.exec(sql)
      }
      addColumn('priority', 'ALTER TABLE tasks ADD COLUMN priority INTEGER NOT NULL DEFAULT 0')
      addColumn('attempt', 'ALTER TABLE tasks ADD COLUMN attempt INTEGER NOT NULL DEFAULT 0')
      addColumn('retry_count', 'ALTER TABLE tasks ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0')
      addColumn('max_attempts', 'ALTER TABLE tasks ADD COLUMN max_attempts INTEGER NOT NULL DEFAULT 1')
      addColumn('available_at', 'ALTER TABLE tasks ADD COLUMN available_at TEXT')
      addColumn('queue_payload_json', "ALTER TABLE tasks ADD COLUMN queue_payload_json TEXT")
      addColumn('heartbeat_at', 'ALTER TABLE tasks ADD COLUMN heartbeat_at TEXT')
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_tasks_queue_claim
        ON tasks(status, available_at, priority DESC, created_at ASC)
      `)
    },
  },
  {
    version: 7,
    name: 'publish-history-and-versions',
    apply: (db) => {
      const taskColumns = db.pragma('table_info(tasks)') as Array<{ name: string }>
      if (!taskColumns.some((column) => column.name === 'retry_count')) {
        db.exec('ALTER TABLE tasks ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0')
      }
      const columns = db.pragma('table_info(publish_items)') as Array<{ name: string }>
      const addColumn = (name: string, sql: string) => {
        if (!columns.some((column) => column.name === name)) db.exec(sql)
      }
      addColumn('external_id', 'ALTER TABLE publish_items ADD COLUMN external_id TEXT')
      addColumn('last_error', 'ALTER TABLE publish_items ADD COLUMN last_error TEXT')
      addColumn('retry_count', 'ALTER TABLE publish_items ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0')
      addColumn('last_checked_at', 'ALTER TABLE publish_items ADD COLUMN last_checked_at TEXT')
      db.exec(`
        CREATE TABLE IF NOT EXISTS publish_attempts (
          id TEXT PRIMARY KEY,
          publish_item_id TEXT REFERENCES publish_items(id) ON DELETE CASCADE,
          platform TEXT NOT NULL,
          action TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('running','success','failed')),
          media_id TEXT,
          error_message TEXT,
          retry_no INTEGER NOT NULL DEFAULT 0,
          request_json TEXT NOT NULL DEFAULT '{}',
          result_json TEXT NOT NULL DEFAULT '{}',
          started_at TEXT NOT NULL,
          finished_at TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_publish_attempts_item_time ON publish_attempts(publish_item_id, created_at DESC);
        CREATE TABLE IF NOT EXISTS publish_versions (
          id TEXT PRIMARY KEY,
          publish_item_id TEXT NOT NULL REFERENCES publish_items(id) ON DELETE CASCADE,
          version_no INTEGER NOT NULL,
          title TEXT NOT NULL DEFAULT '',
          body_md TEXT NOT NULL DEFAULT '',
          body_html TEXT NOT NULL DEFAULT '',
          snapshot_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL,
          UNIQUE(publish_item_id, version_no)
        );
        CREATE INDEX IF NOT EXISTS idx_publish_versions_item_no ON publish_versions(publish_item_id, version_no DESC);
      `)
    },
  },
  {
    version: 8,
    name: 'publish-scheduled-at',
    apply: (db) => {
      const columns = db.pragma('table_info(publish_items)') as Array<{ name: string }>
      if (!columns.some((column) => column.name === 'scheduled_at')) {
        db.exec('ALTER TABLE publish_items ADD COLUMN scheduled_at TEXT')
      }
      db.exec('CREATE INDEX IF NOT EXISTS idx_publish_items_scheduled ON publish_items(scheduled_at)')
    },
  },
  {
    version: 9,
    name: 'comic-studio-v1',
    sql: `
      CREATE TABLE IF NOT EXISTS comic_projects (
        id TEXT PRIMARY KEY,
        creation_id TEXT REFERENCES creations(id) ON DELETE SET NULL,
        title TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '[]',
        source_json TEXT NOT NULL DEFAULT '[]',
        vision_json TEXT,
        settings_json TEXT NOT NULL DEFAULT '{}',
        style_snapshot_json TEXT NOT NULL DEFAULT '{}',
        plan_json TEXT,
        status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN
          ('draft','queued','running','paused','awaiting_confirm','completed','failed','cancelled')),
        stage TEXT NOT NULL DEFAULT 'idle',
        stage_detail TEXT NOT NULL DEFAULT '',
        error_code TEXT,
        error_message TEXT,
        task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
        version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_comic_projects_updated ON comic_projects(deleted_at, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_comic_projects_task ON comic_projects(task_id);

      CREATE TABLE IF NOT EXISTS comic_panels (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES comic_projects(id) ON DELETE CASCADE,
        panel_index INTEGER NOT NULL CHECK(panel_index >= 1),
        scene TEXT NOT NULL DEFAULT '',
        caption TEXT NOT NULL DEFAULT '',
        dialogues_json TEXT NOT NULL DEFAULT '[]',
        prompt_json TEXT NOT NULL DEFAULT '{}',
        character_ids_json TEXT NOT NULL DEFAULT '[]',
        raw_asset_id TEXT REFERENCES assets(id) ON DELETE SET NULL,
        composed_asset_id TEXT REFERENCES assets(id) ON DELETE SET NULL,
        text_placement TEXT NOT NULL DEFAULT 'bottom' CHECK(text_placement IN ('none','bottom','bubble','top')),
        history_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN
          ('pending','generating','composing','completed','failed','cancelled')),
        error_code TEXT,
        error_message TEXT,
        attempt INTEGER NOT NULL DEFAULT 0,
        seed INTEGER,
        version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(project_id, panel_index)
      );
      CREATE INDEX IF NOT EXISTS idx_comic_panels_project ON comic_panels(project_id, panel_index ASC);

      CREATE TABLE IF NOT EXISTS comic_styles (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT '自定义',
        schema_version INTEGER NOT NULL DEFAULT 1,
        style_json TEXT NOT NULL,
        preview_asset_id TEXT REFERENCES assets(id) ON DELETE SET NULL,
        is_favorite INTEGER NOT NULL DEFAULT 0 CHECK(is_favorite IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_comic_styles_updated ON comic_styles(deleted_at, is_favorite DESC, updated_at DESC);

      CREATE TABLE IF NOT EXISTS comic_workflows (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        purpose TEXT NOT NULL DEFAULT 'textToImage' CHECK(purpose IN
          ('textToImage','imageToImage','styleRef','characterRef','multiRef')),
        backend_id TEXT,
        workflow_json TEXT NOT NULL,
        mapping_json TEXT NOT NULL,
        capabilities_json TEXT NOT NULL DEFAULT '["textToImage"]',
        enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
        verified INTEGER NOT NULL DEFAULT 0 CHECK(verified IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_comic_workflows_backend ON comic_workflows(backend_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS comic_characters (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        reference_asset_ids_json TEXT NOT NULL DEFAULT '[]',
        tags_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_comic_characters_updated ON comic_characters(deleted_at, updated_at DESC);
    `,
  },
]

export const latestSchemaVersion = migrations.at(-1)?.version ?? 0

export function getSchemaVersion(db: Database.Database) {
  return db.pragma('user_version', { simple: true }) as number
}

export function migrateDatabase(db: Database.Database) {
  const currentVersion = getSchemaVersion(db)
  if (currentVersion > latestSchemaVersion) {
    throw new Error(`Database schema ${currentVersion} is newer than supported schema ${latestSchemaVersion}`)
  }

  for (const migration of migrations) {
    if (migration.version <= currentVersion) continue
    db.transaction(() => {
      if (migration.sql) db.exec(migration.sql)
      migration.apply?.(db)
      db.pragma(`user_version = ${migration.version}`)
    })()
  }
}
