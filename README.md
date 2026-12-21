# OpenDocs

[![Deploy with Clawnify](https://app.clawnify.com/deploy-button.svg)](https://app.clawnify.com/deploy?repo=clawnify/OpenDocs)

Part of the [Clawnify v1 library](https://www.clawnify.com/v1/internal-wiki?utm_source=github&utm_medium=readme&utm_campaign=OpenDocs): working internal apps you add to your workspace and adapt to your business.

An open-source Notion alternative with nested pages, block-based editing, and slash commands. Built with **Preact + Hono + SQLite**. Deploys to [Clawnify](https://clawnify.com), which runs sign-in and access for it.

## Features

- **Block-based editor** — headings, paragraphs, bulleted/numbered lists, to-dos, toggles, code blocks, quotes, callouts, and dividers
- **Slash commands** — type `/` to insert any block type with a searchable dropdown menu
- **Nested pages** — unlimited page hierarchy with a collapsible sidebar tree
- **Inline formatting** — bold (`Ctrl+B`), italic (`Ctrl+I`), and inline code (`Ctrl+E`)
- **Drag-and-drop** — reorder blocks by dragging the grip handle
- **Auto-save** — changes saved automatically with debounced writes (800ms)
- **Page icons** — emoji icon picker for every page
- **Favorites** — star pages for quick access at the top of the sidebar
- **Search** — filter pages instantly from the sidebar search bar
- **URL-based routing** — bookmarkable `/page/:id` URLs with browser back/forward support

## Quickstart

```bash
git clone https://github.com/clawnify/OpenDocs.git
cd open-docs
pnpm install
```

Start the dev server:

```bash
pnpm dev
```

Open `http://localhost:5179` in your browser. The database schema and welcome page are created automatically on startup.

## Tech Stack

| Layer | Technology |
|-------|-----------|
| **Frontend** | Preact, TypeScript, Vite |
| **Backend** | Hono (OpenAPI + Zod validation) |
| **Database** | SQLite (better-sqlite3, WAL mode) |
| **Icons** | Lucide |

### Prerequisites

- Node.js 20+
- pnpm

## Architecture

```
src/
  server/
    index.ts    — Hono API with OpenAPI/Zod route definitions
    db.ts       — SQLite database adapter (WAL, foreign keys)
    dev.ts      — Dev + production server entry point
    schema.sql  — Database schema (pages, blocks) + seed data
  client/
    app.tsx           — Root component with router
    context.tsx       — Preact context for docs state
    hooks/
      use-router.ts   — pushState URL routing (/page/:id)
      use-docs.ts     — Pages + blocks state management with auto-save
    components/
      sidebar.tsx       — Page tree with search, favorites, nested expand/collapse
      page-view.tsx     — Page header with title editing + icon picker
      block-editor.tsx  — Block-based content editor with drag-and-drop
      slash-menu.tsx    — Slash command dropdown menu
      empty-state.tsx   — Empty state when no page is selected
```

### API Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/pages` | List all pages |
| POST | `/api/pages` | Create a new page |
| GET | `/api/pages/:id` | Get a page with its blocks |
| PATCH | `/api/pages/:id` | Update page title, icon, parent, or favorite status |
| DELETE | `/api/pages/:id` | Delete a page and all children |
| PUT | `/api/pages/:id/blocks` | Bulk save all blocks for a page |
| POST | `/api/pages/:id/blocks` | Add a single block to a page |
| PATCH | `/api/blocks/:id` | Update a block's type, content, or metadata |
| DELETE | `/api/blocks/:id` | Delete a block |

### Block Types

| Type | Description |
|------|-------------|
| `paragraph` | Plain text |
| `heading_1` | Large heading |
| `heading_2` | Medium heading |
| `heading_3` | Small heading |
| `bulleted_list` | Bulleted list item |
| `numbered_list` | Numbered list item |
| `todo` | Checkbox item |
| `toggle` | Collapsible content |
| `code` | Code block (monospace) |
| `quote` | Block quote |
| `callout` | Highlighted callout with icon |
| `divider` | Horizontal divider |

## Deploy

```bash
npx clawnify deploy
```

<!-- clawnify:access:start -->
## Sign-in and access

On [Clawnify](https://clawnify.com), sign-in, access and roles are run by the platform, not written into this app: they are the code where one mistake exposes your data.

- **One sign-in for every app.** Your team signs in to Clawnify once. This app has no login page, password reset or user table of its own.
- **Private by default.** Only your workspace's members and agents can open it. Every other request is refused before it reaches the app's code. Owners can require two-factor sign-in.
- **People and roles.** Each request carries the verified person (`user(c)` from `@clawnify/app`), and `members(env)` (0.4.20 and later) lists the workspace with names, photos and roles. `hasRole(c, "admin")` keeps an action to admins on Team plans and above.
- **Public only where declared.** As shipped, every path is private. To open one to anyone, such as a form or a webhook, list it under `api.public_routes` in `clawnify.json`.

Running this app outside Clawnify? There is no sign-in in the code, so put your own in front of it. [How access works](https://docs.clawnify.com/concepts/apps/#who-can-open-your-app)
<!-- clawnify:access:end -->

## License

MIT
