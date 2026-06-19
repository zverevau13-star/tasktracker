import express from 'express';
import db, { DEFAULT_LABEL_COLORS } from './db.js';
import { requireAuth } from './auth.js';
import { subscribe, broadcast } from './events.js';

const router = express.Router();

// ---- Helpers ---------------------------------------------------------------

// Returns the member row if the user can access the board, else null.
function membership(boardId, userId) {
  return db
    .prepare('SELECT role FROM board_members WHERE board_id = ? AND user_id = ?')
    .get(boardId, userId);
}

// Express middleware factory: ensures req.user is a member of :boardId.
function requireMember(req, res, next) {
  const boardId = req.params.boardId || req.body.boardId;
  const m = membership(boardId, req.user.id);
  if (!m) return res.status(403).json({ error: 'not a member of this board' });
  req.boardId = Number(boardId);
  req.role = m.role;
  next();
}

// Loads the whole board tree (lists + cards) in the shape the frontend wants.
function loadBoard(boardId) {
  const board = db.prepare('SELECT * FROM boards WHERE id = ?').get(boardId);
  if (!board) return null;
  const lists = db
    .prepare('SELECT * FROM lists WHERE board_id = ? ORDER BY position')
    .all(boardId);
  const cards = db
    .prepare(
      `SELECT c.* FROM cards c JOIN lists l ON l.id = c.list_id
       WHERE l.board_id = ? ORDER BY c.position`
    )
    .all(boardId);
  const members = db
    .prepare(
      `SELECT u.id, u.name, u.email, bm.role
       FROM board_members bm JOIN users u ON u.id = bm.user_id
       WHERE bm.board_id = ?`
    )
    .all(boardId);

  // All labels defined on this board.
  const labels = db.prepare('SELECT * FROM labels WHERE board_id = ? ORDER BY id').all(boardId);

  // Label assignments + checklist items for every card on the board, fetched
  // in two queries (not per-card) to avoid the N+1 problem.
  const cardIds = cards.map((c) => c.id);
  const inClause = cardIds.length ? cardIds.map(() => '?').join(',') : 'NULL';
  const labelLinks = cardIds.length
    ? db.prepare(`SELECT * FROM card_labels WHERE card_id IN (${inClause})`).all(...cardIds)
    : [];
  const checkItems = cardIds.length
    ? db
        .prepare(`SELECT * FROM checklist_items WHERE card_id IN (${inClause}) ORDER BY position`)
        .all(...cardIds)
    : [];

  for (const c of cards) {
    c.labels = labelLinks.filter((l) => l.card_id === c.id).map((l) => l.label_id);
    c.checklist = checkItems.filter((ci) => ci.card_id === c.id);
  }
  for (const l of lists) l.cards = cards.filter((c) => c.list_id === l.id);
  return { ...board, lists, labels, members };
}

// Every route below requires a logged-in user.
router.use(requireAuth);

// ---- Boards ----------------------------------------------------------------

// List every board the user owns or has been invited to.
router.get('/boards', (req, res) => {
  const boards = db
    .prepare(
      `SELECT b.*, bm.role FROM boards b
       JOIN board_members bm ON bm.board_id = b.id
       WHERE bm.user_id = ? ORDER BY b.created_at DESC`
    )
    .all(req.user.id);
  res.json(boards);
});

// Create a board; the creator is automatically its owner-member.
router.post('/boards', (req, res) => {
  const title = (req.body.title || '').trim();
  if (!title) return res.status(400).json({ error: 'title required' });

  // node:sqlite has no db.transaction() helper, so wrap manually.
  db.exec('BEGIN');
  let id;
  try {
    const info = db
      .prepare('INSERT INTO boards (title, owner_id) VALUES (?, ?)')
      .run(title, req.user.id);
    id = Number(info.lastInsertRowid);
    db.prepare(
      "INSERT INTO board_members (board_id, user_id, role) VALUES (?, ?, 'owner')"
    ).run(id, req.user.id);
    // Seed the six default label colours so the user has a palette to apply.
    const insLabel = db.prepare('INSERT INTO labels (board_id, name, color) VALUES (?, ?, ?)');
    for (const color of DEFAULT_LABEL_COLORS) insLabel.run(id, '', color);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    return res.status(500).json({ error: 'could not create board' });
  }
  res.json(loadBoard(id));
});

// Full board contents.
router.get('/boards/:boardId', requireMember, (req, res) => {
  res.json(loadBoard(req.boardId));
});

router.delete('/boards/:boardId', requireMember, (req, res) => {
  if (req.role !== 'owner')
    return res.status(403).json({ error: 'only the owner can delete a board' });
  db.prepare('DELETE FROM boards WHERE id = ?').run(req.boardId);
  res.json({ ok: true });
});

// Invite a colleague by email so they can collaborate on the board.
router.post('/boards/:boardId/members', requireMember, (req, res) => {
  const email = (req.body.email || '').toLowerCase().trim();
  const user = db.prepare('SELECT id, name, email FROM users WHERE email = ?').get(email);
  if (!user) return res.status(404).json({ error: 'no user with that email' });
  db.prepare(
    "INSERT OR IGNORE INTO board_members (board_id, user_id, role) VALUES (?, ?, 'editor')"
  ).run(req.boardId, user.id);
  broadcast(req.boardId, { type: 'board' });
  res.json(loadBoard(req.boardId));
});

// ---- Lists -----------------------------------------------------------------

router.post('/boards/:boardId/lists', requireMember, (req, res) => {
  const title = (req.body.title || '').trim();
  if (!title) return res.status(400).json({ error: 'title required' });
  const max = db
    .prepare('SELECT MAX(position) AS m FROM lists WHERE board_id = ?')
    .get(req.boardId).m;
  const info = db
    .prepare('INSERT INTO lists (board_id, title, position) VALUES (?, ?, ?)')
    .run(req.boardId, title, (max || 0) + 1);
  broadcast(req.boardId, { type: 'board' });
  res.json({ id: Number(info.lastInsertRowid) });
});

router.patch('/lists/:id', (req, res) => {
  const list = db.prepare('SELECT * FROM lists WHERE id = ?').get(req.params.id);
  if (!list || !membership(list.board_id, req.user.id))
    return res.status(403).json({ error: 'forbidden' });
  const title = (req.body.title ?? list.title).trim();
  db.prepare('UPDATE lists SET title = ? WHERE id = ?').run(title, list.id);
  broadcast(list.board_id, { type: 'board' });
  res.json({ ok: true });
});

router.delete('/lists/:id', (req, res) => {
  const list = db.prepare('SELECT * FROM lists WHERE id = ?').get(req.params.id);
  if (!list || !membership(list.board_id, req.user.id))
    return res.status(403).json({ error: 'forbidden' });
  db.prepare('DELETE FROM lists WHERE id = ?').run(list.id);
  broadcast(list.board_id, { type: 'board' });
  res.json({ ok: true });
});

// Drag-and-drop a whole list to a new horizontal position. Same midpoint
// trick as cards: the client sends the positions of the neighbouring columns.
router.patch('/lists/:id/move', (req, res) => {
  const list = db.prepare('SELECT * FROM lists WHERE id = ?').get(req.params.id);
  if (!list || !membership(list.board_id, req.user.id))
    return res.status(403).json({ error: 'forbidden' });
  const { before, after } = req.body;
  let position;
  if (before == null && after == null) position = 1;
  else if (before == null) position = after - 1;
  else if (after == null) position = before + 1;
  else position = (before + after) / 2;
  db.prepare('UPDATE lists SET position = ? WHERE id = ?').run(position, list.id);
  broadcast(list.board_id, { type: 'board' });
  res.json({ ok: true });
});

// ---- Cards -----------------------------------------------------------------

router.post('/lists/:id/cards', (req, res) => {
  const list = db.prepare('SELECT * FROM lists WHERE id = ?').get(req.params.id);
  if (!list || !membership(list.board_id, req.user.id))
    return res.status(403).json({ error: 'forbidden' });
  const title = (req.body.title || '').trim();
  if (!title) return res.status(400).json({ error: 'title required' });
  const max = db
    .prepare('SELECT MAX(position) AS m FROM cards WHERE list_id = ?')
    .get(list.id).m;
  const info = db
    .prepare('INSERT INTO cards (list_id, title, position) VALUES (?, ?, ?)')
    .run(list.id, title, (max || 0) + 1);
  broadcast(list.board_id, { type: 'board' });
  res.json({ id: Number(info.lastInsertRowid) });
});

router.patch('/cards/:id', (req, res) => {
  const card = db
    .prepare(
      'SELECT c.*, l.board_id FROM cards c JOIN lists l ON l.id = c.list_id WHERE c.id = ?'
    )
    .get(req.params.id);
  if (!card || !membership(card.board_id, req.user.id))
    return res.status(403).json({ error: 'forbidden' });
  const title = (req.body.title ?? card.title).trim();
  const description = req.body.description ?? card.description;
  // due_date: undefined = leave as-is; null or '' = clear; string = set.
  const due_date =
    req.body.due_date === undefined ? card.due_date : req.body.due_date || null;
  db.prepare('UPDATE cards SET title = ?, description = ?, due_date = ? WHERE id = ?').run(
    title,
    description,
    due_date,
    card.id
  );
  broadcast(card.board_id, { type: 'board' });
  res.json({ ok: true });
});

// Drag-and-drop: move a card to a target list at a target position.
router.patch('/cards/:id/move', (req, res) => {
  const card = db
    .prepare(
      'SELECT c.*, l.board_id FROM cards c JOIN lists l ON l.id = c.list_id WHERE c.id = ?'
    )
    .get(req.params.id);
  if (!card || !membership(card.board_id, req.user.id))
    return res.status(403).json({ error: 'forbidden' });

  const targetListId = Number(req.body.listId);
  const targetList = db.prepare('SELECT * FROM lists WHERE id = ?').get(targetListId);
  if (!targetList || targetList.board_id !== card.board_id)
    return res.status(400).json({ error: 'invalid target list' });

  // Position = average of the neighbours it's dropped between (see db.js insight).
  const { before, after } = req.body; // positions of neighbouring cards, or null
  let position;
  if (before == null && after == null) position = 1;
  else if (before == null) position = after - 1;
  else if (after == null) position = before + 1;
  else position = (before + after) / 2;

  db.prepare('UPDATE cards SET list_id = ?, position = ? WHERE id = ?').run(
    targetListId,
    position,
    card.id
  );
  broadcast(card.board_id, { type: 'board' });
  res.json({ ok: true });
});

router.delete('/cards/:id', (req, res) => {
  const card = db
    .prepare(
      'SELECT c.*, l.board_id FROM cards c JOIN lists l ON l.id = c.list_id WHERE c.id = ?'
    )
    .get(req.params.id);
  if (!card || !membership(card.board_id, req.user.id))
    return res.status(403).json({ error: 'forbidden' });
  db.prepare('DELETE FROM cards WHERE id = ?').run(card.id);
  broadcast(card.board_id, { type: 'board' });
  res.json({ ok: true });
});

// ---- Labels ----------------------------------------------------------------

// Resolve a card together with its board id, or null. Used by routes that key
// off a card id and need to authorise against the owning board.
function cardWithBoard(id) {
  return db
    .prepare('SELECT c.*, l.board_id FROM cards c JOIN lists l ON l.id = c.list_id WHERE c.id = ?')
    .get(id);
}

// Toggle a label on/off for a card.
router.post('/cards/:id/labels/:labelId', (req, res) => {
  const card = cardWithBoard(req.params.id);
  if (!card || !membership(card.board_id, req.user.id))
    return res.status(403).json({ error: 'forbidden' });
  const labelId = Number(req.params.labelId);
  const exists = db
    .prepare('SELECT 1 FROM card_labels WHERE card_id = ? AND label_id = ?')
    .get(card.id, labelId);
  if (exists)
    db.prepare('DELETE FROM card_labels WHERE card_id = ? AND label_id = ?').run(card.id, labelId);
  else
    db.prepare('INSERT INTO card_labels (card_id, label_id) VALUES (?, ?)').run(card.id, labelId);
  broadcast(card.board_id, { type: 'board' });
  res.json({ ok: true });
});

// Rename a label (its colour stays fixed).
router.patch('/labels/:id', (req, res) => {
  const label = db.prepare('SELECT * FROM labels WHERE id = ?').get(req.params.id);
  if (!label || !membership(label.board_id, req.user.id))
    return res.status(403).json({ error: 'forbidden' });
  db.prepare('UPDATE labels SET name = ? WHERE id = ?').run((req.body.name || '').trim(), label.id);
  broadcast(label.board_id, { type: 'board' });
  res.json({ ok: true });
});

// ---- Checklist -------------------------------------------------------------

router.post('/cards/:id/checklist', (req, res) => {
  const card = cardWithBoard(req.params.id);
  if (!card || !membership(card.board_id, req.user.id))
    return res.status(403).json({ error: 'forbidden' });
  const text = (req.body.text || '').trim();
  if (!text) return res.status(400).json({ error: 'text required' });
  const max = db
    .prepare('SELECT MAX(position) AS m FROM checklist_items WHERE card_id = ?')
    .get(card.id).m;
  const info = db
    .prepare('INSERT INTO checklist_items (card_id, text, position) VALUES (?, ?, ?)')
    .run(card.id, text, (max || 0) + 1);
  broadcast(card.board_id, { type: 'board' });
  res.json({ id: Number(info.lastInsertRowid) });
});

// Resolve a checklist item + its board for auth.
function checkItemWithBoard(id) {
  return db
    .prepare(
      `SELECT ci.*, l.board_id FROM checklist_items ci
       JOIN cards c ON c.id = ci.card_id
       JOIN lists l ON l.id = c.list_id WHERE ci.id = ?`
    )
    .get(id);
}

router.patch('/checklist/:id', (req, res) => {
  const item = checkItemWithBoard(req.params.id);
  if (!item || !membership(item.board_id, req.user.id))
    return res.status(403).json({ error: 'forbidden' });
  const text = (req.body.text ?? item.text).trim();
  const done = req.body.done === undefined ? item.done : req.body.done ? 1 : 0;
  db.prepare('UPDATE checklist_items SET text = ?, done = ? WHERE id = ?').run(text, done, item.id);
  broadcast(item.board_id, { type: 'board' });
  res.json({ ok: true });
});

router.delete('/checklist/:id', (req, res) => {
  const item = checkItemWithBoard(req.params.id);
  if (!item || !membership(item.board_id, req.user.id))
    return res.status(403).json({ error: 'forbidden' });
  db.prepare('DELETE FROM checklist_items WHERE id = ?').run(item.id);
  broadcast(item.board_id, { type: 'board' });
  res.json({ ok: true });
});

// ---- Live updates (SSE) ----------------------------------------------------
// The browser opens this stream; we push {type:'board'} whenever anything on
// the board changes so the client knows to re-fetch.
router.get('/boards/:boardId/stream', requireMember, (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.write('retry: 3000\n\n');
  subscribe(req.boardId, res, req.user);
});

export default router;
