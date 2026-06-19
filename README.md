# Task Tracker

A Trello-style task tracker with **user authorization**, **SQLite** storage, and
**live collaboration** — when a colleague moves a card, everyone watching the
board sees it update without refreshing.

## Features

- **Auth** — register / log in. Passwords hashed with bcrypt, sessions via JWT.
- **Boards → Lists → Cards** — the classic Trello hierarchy.
- **Drag & drop** — reorder cards within/between lists *and* reorder whole columns; order persists.
- **Card details** — title, description, **due date** (with overdue highlight),
  **labels** (6-colour palette), and a **checklist** with progress tracking.
- **Collaboration** — invite colleagues by email; they get `editor` access.
- **Live updates** — changes broadcast to all viewers via Server-Sent Events.
- **Presence** — coloured avatars in the header show who is viewing the board right now.

## Tech stack

| Layer    | Choice                                   |
|----------|------------------------------------------|
| Server   | Express                                  |
| Database | SQLite via Node's built-in `node:sqlite` |
| Auth     | bcryptjs + jsonwebtoken (JWT)            |
| Realtime | Server-Sent Events (no extra library)    |
| Frontend | Vanilla JS + CSS (no framework)          |

> Uses Node's **built-in** SQLite, so there is no native compilation step.
> Requires **Node 22.5+** (Node 26 recommended).

## Run

```bash
npm install
npm start          # http://localhost:3000
# or: npm run dev  (auto-restart on file changes)
```

Set a real secret in production: `JWT_SECRET=<something-long>`.

The database file `data.sqlite` is created automatically on first run.
Delete it to reset all data.

## Try collaboration locally

1. Open `http://localhost:3000`, register **two** accounts (in two browsers or
   one normal + one incognito window).
2. With account A, create a board and click **+ Invite colleague**, entering
   account B's email.
3. Open the same board as account B. Move a card in one window and watch the
   other update live.

## Project layout

```
server/
  index.js    Express entry point + static file serving
  db.js       SQLite connection + schema
  auth.js     register / login routes + requireAuth middleware
  boards.js   boards / lists / cards CRUD + SSE stream
  events.js   per-board pub/sub for live updates
public/
  index.html  auth screen + app shell
  app.js       client logic (auth, drag-drop, SSE)
  style.css    dark Trello-like theme
```

## API overview

| Method | Path                          | Purpose                       |
|--------|-------------------------------|-------------------------------|
| POST   | `/api/auth/register`          | create account → JWT          |
| POST   | `/api/auth/login`             | log in → JWT                  |
| GET    | `/api/boards`                 | boards you own or share       |
| POST   | `/api/boards`                 | create board                  |
| GET    | `/api/boards/:id`             | full board tree               |
| POST   | `/api/boards/:id/members`     | invite a colleague by email   |
| POST   | `/api/boards/:id/lists`       | add a list                    |
| PATCH  | `/api/lists/:id/move`         | drag a column to a new order  |
| POST   | `/api/lists/:id/cards`        | add a card                    |
| PATCH  | `/api/cards/:id`              | edit title/description/due    |
| PATCH  | `/api/cards/:id/move`         | drag to a list/position       |
| POST   | `/api/cards/:id/labels/:lid`  | toggle a label on a card      |
| POST   | `/api/cards/:id/checklist`    | add a checklist item          |
| PATCH  | `/api/checklist/:id`          | check/rename an item          |
| DELETE | `/api/checklist/:id`          | remove an item                |
| GET    | `/api/boards/:id/stream`      | SSE live-update + presence    |

All routes except register/login require an `Authorization: Bearer <token>`
header (the SSE stream accepts `?token=` since EventSource can't set headers).
