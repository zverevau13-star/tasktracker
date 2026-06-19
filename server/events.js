// A tiny per-board pub/sub for Server-Sent Events (SSE).
// Each connected browser keeps an open HTTP response; when anyone mutates a
// board we write an event to every subscriber of that board. This is how a
// colleague's change appears on your screen without a refresh.
//
// We also use the set of open connections to compute "presence" — which users
// are currently looking at a board — and push that list whenever it changes.

const subscribers = new Map(); // boardId -> Set<{ res, user }>

export function subscribe(boardId, res, user) {
  boardId = String(boardId);
  if (!subscribers.has(boardId)) subscribers.set(boardId, new Set());
  const entry = { res, user };
  subscribers.get(boardId).add(entry);
  sendPresence(boardId);

  res.on('close', () => {
    const set = subscribers.get(boardId);
    if (set) {
      set.delete(entry);
      if (set.size === 0) subscribers.delete(boardId);
      else sendPresence(boardId);
    }
  });
}

// Broadcast a change to everyone watching this board.
export function broadcast(boardId, payload) {
  const set = subscribers.get(String(boardId));
  if (!set) return;
  const data = `data: ${JSON.stringify(payload)}\n\n`;
  for (const { res } of set) res.write(data);
}

// Push the de-duplicated list of viewers (a colleague may have two tabs open).
function sendPresence(boardId) {
  const set = subscribers.get(String(boardId));
  if (!set) return;
  const byId = new Map();
  for (const { user } of set) byId.set(user.id, { id: user.id, name: user.name });
  broadcast(boardId, { type: 'presence', viewers: [...byId.values()] });
}
