import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));

// node:sqlite is Node's built-in SQLite (Node 22.5+). No native build needed.
// DB_PATH lets a background service point at a fixed absolute location; the
// default sits next to the project regardless of the current working dir.
const dbPath = process.env.DB_PATH || join(__dirname, '..', 'data.sqlite');
const db = new DatabaseSync(dbPath);

// WAL lets readers and one writer work concurrently — matters when several
// colleagues hit the API at once. Foreign keys must be opted into for cascades.
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    email      TEXT UNIQUE NOT NULL,
    name       TEXT NOT NULL,
    password   TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS boards (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT NOT NULL,
    owner_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Membership join table: which users may see/edit which board, and their role.
  CREATE TABLE IF NOT EXISTS board_members (
    board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    user_id  INTEGER NOT NULL REFERENCES users(id)  ON DELETE CASCADE,
    role     TEXT NOT NULL DEFAULT 'editor',   -- 'owner' | 'editor'
    PRIMARY KEY (board_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS lists (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    board_id  INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    title     TEXT NOT NULL,
    position  REAL NOT NULL
  );

  CREATE TABLE IF NOT EXISTS cards (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    list_id     INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
    title       TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    due_date    TEXT,                       -- ISO date or NULL
    position    REAL NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Board-level labels (colour + optional name), Trello-style.
  CREATE TABLE IF NOT EXISTS labels (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    name     TEXT NOT NULL DEFAULT '',
    color    TEXT NOT NULL
  );

  -- Which labels are applied to which cards (many-to-many).
  CREATE TABLE IF NOT EXISTS card_labels (
    card_id  INTEGER NOT NULL REFERENCES cards(id)  ON DELETE CASCADE,
    label_id INTEGER NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
    PRIMARY KEY (card_id, label_id)
  );

  -- Checklist items belonging to a card.
  CREATE TABLE IF NOT EXISTS checklist_items (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    card_id  INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    text     TEXT NOT NULL,
    done     INTEGER NOT NULL DEFAULT 0,
    position REAL NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_lists_board ON lists(board_id);
  CREATE INDEX IF NOT EXISTS idx_cards_list  ON cards(list_id);
  CREATE INDEX IF NOT EXISTS idx_labels_board ON labels(board_id);
  CREATE INDEX IF NOT EXISTS idx_checklist_card ON checklist_items(card_id);
`);

// --- Lightweight migration for databases created before these columns -------
// CREATE TABLE IF NOT EXISTS never alters an existing table, so add any
// missing column explicitly. Safe to run on every boot.
function ensureColumn(table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}
ensureColumn('cards', 'due_date', 'TEXT');

// The six default Trello-style label colours, seeded per board.
export const DEFAULT_LABEL_COLORS = [
  '#4bce97', '#f5cd47', '#fea362', '#f87168', '#9f8fef', '#579dff',
];

export default db;
