// ===========================================================================
// Small global state. The JWT token lives in localStorage so a refresh keeps
// you logged in. `state.board` holds the currently open board, if any.
// ===========================================================================
const state = {
  token: localStorage.getItem('token') || null,
  user: JSON.parse(localStorage.getItem('user') || 'null'),
  board: null,
  stream: null, // the open EventSource for live updates
};

// --- API helper: attaches the Bearer token and parses JSON / errors ---------
async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch('/api' + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(state.token ? { Authorization: 'Bearer ' + state.token } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) { logout(); throw new Error('unauthorized'); }
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (!res.ok) throw new Error(data?.error || 'request failed');
  return data;
}

// 2026-06-15 -> "Jun 15". Avoids timezone shifts by parsing parts directly.
function formatDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  return months[m - 1] + ' ' + d;
}

const $ = (sel) => document.querySelector(sel);
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  for (const k of kids) n.append(k);
  return n;
};

// ===========================================================================
// AUTH
// ===========================================================================
let authMode = 'login';

$('#authToggle').onclick = () => {
  authMode = authMode === 'login' ? 'register' : 'login';
  const reg = authMode === 'register';
  $('#authTitle').textContent = reg ? 'Create account' : 'Welcome back';
  $('#authSub').textContent = reg ? 'Start tracking your tasks' : 'Log in to your boards';
  $('#authSubmit').textContent = reg ? 'Sign up' : 'Log in';
  $('#authName').classList.toggle('hidden', !reg);
  $('#authToggle').innerHTML = reg
    ? 'Already have an account? <a>Log in</a>'
    : 'New here? <a>Create an account</a>';
  $('#authError').textContent = '';
};

$('#authSubmit').onclick = async () => {
  const email = $('#authEmail').value.trim();
  const password = $('#authPassword').value;
  const name = $('#authName').value.trim();
  try {
    const path = authMode === 'register' ? '/auth/register' : '/auth/login';
    const body = authMode === 'register' ? { email, name, password } : { email, password };
    const { token, user } = await api(path, { method: 'POST', body });
    state.token = token;
    state.user = user;
    localStorage.setItem('token', token);
    localStorage.setItem('user', JSON.stringify(user));
    enterApp();
  } catch (e) {
    $('#authError').textContent = e.message;
  }
};

// Submit auth form on Enter.
$('#auth').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#authSubmit').click(); });

function logout() {
  state.token = null;
  state.user = null;
  localStorage.clear();
  closeStream();
  $('#app').classList.add('hidden');
  $('#auth').classList.remove('hidden');
}
$('#logoutBtn').onclick = logout;

// ===========================================================================
// NAVIGATION
// ===========================================================================
function enterApp() {
  $('#auth').classList.add('hidden');
  $('#app').classList.remove('hidden');
  $('#userBadge').textContent = state.user.name + ' (' + state.user.email + ')';
  showHome();
}

$('#backBtn').onclick = showHome;

async function showHome() {
  closeStream();
  state.board = null;
  $('#board').classList.add('hidden');
  $('#home').classList.remove('hidden');
  $('#appTitle').textContent = 'Your Boards';
  $('#backBtn').classList.add('hidden');
  $('#inviteBtn').classList.add('hidden');
  $('#liveStatus').textContent = '';

  const boards = await api('/boards');
  const grid = $('#boardGrid');
  grid.innerHTML = '';
  for (const b of boards) {
    const tile = el('div', { className: 'board-tile' }, b.title);
    tile.append(el('small', {}, b.role === 'owner' ? 'Owner' : 'Shared with you'));
    tile.onclick = () => openBoard(b.id);
    grid.append(tile);
  }
  const add = el('div', { className: 'board-tile new' }, '+ Create new board');
  add.onclick = createBoard;
  grid.append(add);
}

async function createBoard() {
  const title = prompt('Board title:');
  if (!title) return;
  const board = await api('/boards', { method: 'POST', body: { title } });
  openBoard(board.id);
}

// ===========================================================================
// BOARD VIEW
// ===========================================================================
async function openBoard(id) {
  state.board = await api('/boards/' + id);
  $('#home').classList.add('hidden');
  $('#board').classList.remove('hidden');
  $('#appTitle').textContent = state.board.title;
  $('#backBtn').classList.remove('hidden');
  $('#inviteBtn').classList.remove('hidden');
  renderBoard();
  openStream(id);
}

// Re-fetch the board quietly (used when a live event arrives).
async function refreshBoard() {
  if (!state.board) return;
  try {
    state.board = await api('/boards/' + state.board.id);
    renderBoard();
  } catch { /* board may have been deleted */ }
}

function renderBoard() {
  const root = $('#board');
  root.innerHTML = '';
  for (const list of state.board.lists) root.append(renderList(list));

  // "Add another list" column.
  const addList = el('div', { className: 'add-list' }, '+ Add a list');
  addList.onclick = async () => {
    const title = prompt('List title:');
    if (!title) return;
    await api('/boards/' + state.board.id + '/lists', { method: 'POST', body: { title } });
    refreshBoard();
  };
  root.append(addList);

  // Board-level handlers that reorder whole columns (lists).
  root.ondragover = (e) => {
    if (!e.dataTransfer.types.includes('application/list')) return; // ignore card drags
    e.preventDefault();
  };
  root.ondrop = (e) => {
    if (!e.dataTransfer.types.includes('application/list')) return;
    e.preventDefault();
    onListDrop(e);
  };
}

function renderList(list) {
  const header = el('div', { className: 'list-header' }, list.title);
  header.append(el('span', { className: 'spacer' }));
  const del = el('span', { className: 'del', title: 'Delete list' }, '🗑');
  del.onclick = async () => {
    if (confirm('Delete list "' + list.title + '" and its cards?')) {
      await api('/lists/' + list.id, { method: 'DELETE' });
      refreshBoard();
    }
  };
  header.append(del);

  const cardsEl = el('div', { className: 'cards' });
  cardsEl.dataset.listId = list.id;
  for (const card of list.cards) cardsEl.append(renderCard(card));

  // Drop target wiring (see drag handlers below).
  cardsEl.addEventListener('dragover', onDragOver);
  cardsEl.addEventListener('dragleave', () => cardsEl.classList.remove('drag-over'));
  cardsEl.addEventListener('drop', onDrop);

  const addCard = el('div', { className: 'add-card' }, '+ Add a card');
  addCard.onclick = () => openComposer(list.id, cardsEl, addCard);

  const listNode = el('div', { className: 'list', draggable: true }, header, cardsEl, addCard);
  listNode.dataset.listId = list.id;
  listNode.dataset.position = list.position;
  // Only start a list-drag from the header, and only when not dragging a card.
  listNode.addEventListener('dragstart', (e) => {
    if (e.target.closest('.card')) return; // a card is being dragged, not the list
    listNode.classList.add('dragging');
    e.dataTransfer.setData('application/list', list.id);
  });
  listNode.addEventListener('dragend', () => listNode.classList.remove('dragging'));
  return listNode;
}

function labelColor(id) {
  return (state.board.labels.find((l) => l.id === id) || {}).color || '#888';
}

function renderCard(card) {
  const node = el('div', { className: 'card', draggable: true });
  node.dataset.cardId = card.id;
  node.dataset.position = card.position;

  // Coloured label strip across the top.
  if (card.labels?.length) {
    const strip = el('div', { className: 'label-strip' });
    for (const id of card.labels) {
      const chip = el('span', { className: 'label-chip' });
      chip.style.background = labelColor(id);
      strip.append(chip);
    }
    node.append(strip);
  }

  node.append(el('div', { className: 'card-title' }, card.title));

  // Footer badges: due date, checklist progress, description indicator.
  const badges = el('div', { className: 'card-badges' });
  if (card.due_date) {
    const overdue = new Date(card.due_date) < new Date(new Date().toDateString());
    badges.append(el('span', { className: 'badge due' + (overdue ? ' overdue' : '') },
      '🕑 ' + formatDate(card.due_date)));
  }
  if (card.checklist?.length) {
    const done = card.checklist.filter((c) => c.done).length;
    const cls = 'badge check' + (done === card.checklist.length ? ' complete' : '');
    badges.append(el('span', { className: cls }, '☑ ' + done + '/' + card.checklist.length));
  }
  if (card.description) badges.append(el('span', { className: 'badge' }, '≣'));
  if (badges.children.length) node.append(badges);

  node.onclick = () => openCardModal(card);
  node.addEventListener('dragstart', (e) => {
    e.stopPropagation(); // don't also trigger the list-drag on the parent column
    node.classList.add('dragging');
    e.dataTransfer.setData('text/plain', card.id);
  });
  node.addEventListener('dragend', () => node.classList.remove('dragging'));
  return node;
}

// Inline composer for adding a card without a prompt() dialog.
function openComposer(listId, cardsEl, addBtn) {
  addBtn.classList.add('hidden');
  const ta = el('textarea', { placeholder: 'Enter a title for this card…', rows: 2 });
  const save = el('button', { className: 'btn primary' }, 'Add card');
  const cancel = el('span', { className: 'add-card' }, '✕');
  const box = el('div', { className: 'compose' }, ta,
    el('div', { className: 'row' }, save, cancel));
  cardsEl.parentElement.insertBefore(box, addBtn);
  ta.focus();

  const close = () => { box.remove(); addBtn.classList.remove('hidden'); };
  cancel.onclick = close;
  save.onclick = async () => {
    const title = ta.value.trim();
    if (!title) return close();
    await api('/lists/' + listId + '/cards', { method: 'POST', body: { title } });
    close();
    refreshBoard();
  };
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); save.onclick(); }
    if (e.key === 'Escape') close();
  });
}

// ===========================================================================
// CARD DETAIL MODAL (edit title / description / delete)
// ===========================================================================
function openCardModal(card) {
  // Work on a local copy so label/checklist edits feel instant without waiting
  // for a full board refresh. Title/description/due are saved via the button.
  const local = { ...card, labels: [...(card.labels || [])], checklist: [...(card.checklist || [])] };

  const titleInput = el('input', { value: local.title });
  const descInput = el('textarea', { value: local.description || '' });
  const dueInput = el('input', { type: 'date', value: local.due_date || '' });
  const clearDue = el('span', { className: 'add-card', title: 'Clear' }, '✕');
  clearDue.onclick = () => { dueInput.value = ''; };

  // --- Labels: click a swatch to toggle it on this card ---
  const labelsRow = el('div', { className: 'labels-row' });
  function renderLabels() {
    labelsRow.innerHTML = '';
    for (const lbl of state.board.labels) {
      const on = local.labels.includes(lbl.id);
      const sw = el('span', { className: 'label-swatch' + (on ? ' on' : '') }, lbl.name || '');
      sw.style.background = lbl.color;
      sw.title = on ? 'Click to remove' : 'Click to add';
      sw.onclick = async () => {
        await api('/cards/' + local.id + '/labels/' + lbl.id, { method: 'POST' });
        if (on) local.labels = local.labels.filter((x) => x !== lbl.id);
        else local.labels.push(lbl.id);
        renderLabels();
      };
      labelsRow.append(sw);
    }
  }
  renderLabels();

  // --- Checklist ---
  const checklistEl = el('div', { className: 'checklist' });
  function renderChecklist() {
    checklistEl.innerHTML = '';
    const done = local.checklist.filter((c) => c.done).length;
    if (local.checklist.length)
      checklistEl.append(el('div', { className: 'checklist-progress' },
        done + '/' + local.checklist.length + ' done'));
    for (const item of local.checklist) {
      const cb = el('input', { type: 'checkbox', checked: !!item.done });
      cb.onchange = async () => {
        await api('/checklist/' + item.id, { method: 'PATCH', body: { done: cb.checked } });
        item.done = cb.checked ? 1 : 0;
        renderChecklist();
      };
      const text = el('span', { className: 'check-text' + (item.done ? ' done' : '') }, item.text);
      const rm = el('span', { className: 'check-del', title: 'Remove' }, '✕');
      rm.onclick = async () => {
        await api('/checklist/' + item.id, { method: 'DELETE' });
        local.checklist = local.checklist.filter((c) => c.id !== item.id);
        renderChecklist();
      };
      checklistEl.append(el('div', { className: 'check-item' }, cb, text, rm));
    }
    const input = el('input', { placeholder: 'Add an item and press Enter…', className: 'check-add' });
    input.addEventListener('keydown', async (e) => {
      if (e.key !== 'Enter' || !input.value.trim()) return;
      const { id } = await api('/cards/' + local.id + '/checklist', {
        method: 'POST', body: { text: input.value.trim() },
      });
      local.checklist.push({ id, text: input.value.trim(), done: 0 });
      renderChecklist();
      // keep focus in the (recreated) add input
      checklistEl.querySelector('.check-add').focus();
    });
    checklistEl.append(input);
  }
  renderChecklist();

  const save = el('button', { className: 'btn primary' }, 'Save');
  const del = el('button', { className: 'btn danger' }, 'Delete');
  const close = el('button', { className: 'btn' }, 'Close');

  const modal = el('div', { className: 'modal' },
    el('h3', {}, 'Edit card'),
    el('label', {}, 'Title'), titleInput,
    el('label', {}, 'Labels'), labelsRow,
    el('label', {}, 'Due date'), el('div', { className: 'row' }, dueInput, clearDue),
    el('label', {}, 'Description'), descInput,
    el('label', {}, 'Checklist'), checklistEl,
    el('div', { className: 'actions' }, save, el('span', { className: 'spacer' }), del, close));
  const bg = el('div', { className: 'modal-bg' }, modal);
  bg.onclick = (e) => { if (e.target === bg) { bg.remove(); refreshBoard(); } };
  $('#modalRoot').append(bg);
  titleInput.focus();

  save.onclick = async () => {
    await api('/cards/' + local.id, {
      method: 'PATCH',
      body: { title: titleInput.value.trim(), description: descInput.value, due_date: dueInput.value },
    });
    bg.remove();
    refreshBoard();
  };
  del.onclick = async () => {
    if (!confirm('Delete this card?')) return;
    await api('/cards/' + local.id, { method: 'DELETE' });
    bg.remove();
    refreshBoard();
  };
  close.onclick = () => { bg.remove(); refreshBoard(); };
}

// ===========================================================================
// DRAG & DROP
// Compute the drop position by inspecting the card we're hovering over, then
// tell the server the neighbouring positions so it can pick a midpoint.
// ===========================================================================
function onDragOver(e) {
  e.preventDefault();
  e.currentTarget.classList.add('drag-over');
}

async function onDrop(e) {
  e.preventDefault();
  const cardsEl = e.currentTarget;
  cardsEl.classList.remove('drag-over');
  const cardId = e.dataTransfer.getData('text/plain');
  const listId = Number(cardsEl.dataset.listId);

  // Figure out which siblings the card was dropped between.
  const siblings = [...cardsEl.querySelectorAll('.card')].filter((c) => c.dataset.cardId !== cardId);
  let before = null, after = null;
  for (const sib of siblings) {
    const rect = sib.getBoundingClientRect();
    if (e.clientY > rect.top + rect.height / 2) before = Number(sib.dataset.position);
    else { after = Number(sib.dataset.position); break; }
  }

  await api('/cards/' + cardId + '/move', { method: 'PATCH', body: { listId, before, after } });
  refreshBoard();
}

// Reorder columns: find which lists the dragged column was dropped between,
// using the horizontal (x) midpoint of each sibling column.
async function onListDrop(e) {
  const listId = e.dataTransfer.getData('application/list');
  const cols = [...$('#board').querySelectorAll('.list')].filter((c) => c.dataset.listId !== listId);
  let before = null, after = null;
  for (const col of cols) {
    const rect = col.getBoundingClientRect();
    if (e.clientX > rect.left + rect.width / 2) before = Number(col.dataset.position);
    else { after = Number(col.dataset.position); break; }
  }
  await api('/lists/' + listId + '/move', { method: 'PATCH', body: { before, after } });
  refreshBoard();
}

// ===========================================================================
// INVITE COLLEAGUE
// ===========================================================================
$('#inviteBtn').onclick = async () => {
  const email = prompt('Invite a colleague by their account email:');
  if (!email) return;
  try {
    await api('/boards/' + state.board.id + '/members', { method: 'POST', body: { email } });
    alert(email + ' can now access this board.');
  } catch (e) {
    alert('Could not invite: ' + e.message);
  }
};

// ===========================================================================
// LIVE UPDATES (Server-Sent Events)
// The browser holds an open connection; the server pushes a message whenever
// anyone changes the board, and we re-fetch. This is the "colleagues" feature.
// ===========================================================================
function openStream(boardId) {
  closeStream();
  // EventSource can't set headers, so pass the token as a query param. The
  // server's requireMember reads it from there as a fallback.
  const url = '/api/boards/' + boardId + '/stream?token=' + encodeURIComponent(state.token);
  const es = new EventSource(url);
  es.onopen = () => { $('#liveStatus').innerHTML = '<span class="dot"></span>Live'; };
  es.onmessage = (e) => {
    let msg = {};
    try { msg = JSON.parse(e.data); } catch { return; }
    if (msg.type === 'presence') renderPresence(msg.viewers);
    else refreshBoard();
  };
  es.onerror = () => { $('#liveStatus').textContent = 'reconnecting…'; };
  state.stream = es;
}
function closeStream() {
  if (state.stream) { state.stream.close(); state.stream = null; }
  $('#presence').innerHTML = '';
}

// Render coloured initials for everyone currently viewing this board.
function renderPresence(viewers) {
  const box = $('#presence');
  box.innerHTML = '';
  for (const v of viewers) {
    const initials = v.name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
    const av = el('span', { className: 'avatar', title: v.name + (v.id === state.user.id ? ' (you)' : '') }, initials);
    av.style.background = colorFor(v.id);
    box.append(av);
  }
}

// Deterministic colour per user id so avatars stay stable.
function colorFor(id) {
  const palette = ['#4bce97', '#f5cd47', '#fea362', '#f87168', '#9f8fef', '#579dff', '#f368e0'];
  return palette[id % palette.length];
}

// ===========================================================================
// BOOT
// ===========================================================================
if (state.token && state.user) enterApp();
