import { createApp, createRoute, z } from "@clawnify/app";
import { query, get, run } from "./db.js";
import {
  fetchNotionPageForOpenDocs,
  listNotionPagesApi,
  resolveOpenDocsNotionClient,
  type AssetUploader,
  type CredentialBindingLike,
  type ImportedPage,
} from "./notion-import.js";

type Env = {
  Bindings: {
    DB: D1Database;
    UPLOADS?: R2Bucket;
    CREDENTIALS?: CredentialBindingLike;
  };
};

const app = createApp<Env>({
  title: "OpenDocs API",
  version: "1.0.0",
  description: "A Notion-style document workspace with nested pages and block-based editing.",
});

// ── Sample data ───────────────────────────────────────────────────
//
// The welcome page used to live as INSERT statements in schema.sql. Clawnify
// applies that file as DDL only and rejects anything else, so the seed moved
// here: it runs once, on the first request against an empty database.

const WELCOME_PAGE = { id: "welcome", title: "Welcome to OpenDocs", icon: "👋" };

const WELCOME_BLOCKS: Array<[id: string, type: string, content: string, position: number]> = [
  ["b1", "heading_1", "Welcome to OpenDocs", 0],
  ["b2", "paragraph", "A powerful, open-source document workspace inspired by Notion. Create nested pages, write with blocks, and organize your knowledge.", 1],
  ["b3", "heading_2", "Getting Started", 2],
  ["b4", "bulleted_list", "Click the + button in the sidebar to create a new page", 3],
  ["b5", "bulleted_list", "Type / to open the slash command menu and insert different block types", 4],
  ["b6", "bulleted_list", "Nest pages by dragging them under other pages in the sidebar", 5],
  ["b7", "callout", "Tip: Use keyboard shortcuts like Ctrl+B for bold, Ctrl+I for italic, and Ctrl+E for inline code.", 6],
  ["b8", "heading_2", "Block Types", 7],
  ["b9", "paragraph", "OpenDocs supports many block types:", 8],
  ["b10", "bulleted_list", "Headings (H1, H2, H3)", 9],
  ["b11", "bulleted_list", "Paragraphs with rich text", 10],
  ["b12", "bulleted_list", "Bulleted and numbered lists", 11],
  ["b13", "bulleted_list", "To-do checkboxes", 12],
  ["b14", "bulleted_list", "Toggle blocks", 13],
  ["b15", "bulleted_list", "Code blocks", 14],
  ["b16", "bulleted_list", "Quotes and callouts", 15],
  ["b17", "bulleted_list", "Dividers", 16],
  ["b18", "divider", "", 17],
  ["b19", "quote", "The best way to predict the future is to create it.", 18],
];

let seeded = false;

async function ensureSeeded(): Promise<void> {
  if (seeded) return;
  try {
    // Only ever seed an empty workspace, so a redeploy or a cold isolate never
    // resurrects a page the user deleted.
    const count = await get<{ n: number }>("SELECT COUNT(*) as n FROM pages");
    if ((count?.n ?? 0) === 0) {
      await run(
        "INSERT OR IGNORE INTO pages (id, title, icon) VALUES (?, ?, ?)",
        [WELCOME_PAGE.id, WELCOME_PAGE.title, WELCOME_PAGE.icon]
      );
      for (const [id, type, content, position] of WELCOME_BLOCKS) {
        await run(
          "INSERT OR IGNORE INTO blocks (id, page_id, type, content, position) VALUES (?, ?, ?, ?, ?)",
          [id, WELCOME_PAGE.id, type, content, position]
        );
      }
    }
    seeded = true;
  } catch {
    // Sample data must never fail a request; retry on the next one.
    seeded = false;
  }
}

app.use("*", async (_c, next) => {
  await ensureSeeded();
  await next();
});

// ── DB Row Types ──────────────────────────────────────────────────

interface PageRow {
  id: string;
  parent_id: string | null;
  title: string;
  icon: string | null;
  cover: string | null;
  position: number;
  is_favorite: number;
  created_at: string;
  updated_at: string;
}

interface BlockRow {
  id: string;
  page_id: string;
  type: string;
  content: string;
  metadata: string;
  position: number;
  created_at: string;
  updated_at: string;
}

// ── Schemas ───────────────────────────────────────────────────────

const ErrorSchema = z.object({ error: z.string() }).openapi("Error");
const OkSchema = z.object({ ok: z.boolean() }).openapi("Ok");

const PageSchema = z.object({
  id: z.string(),
  parent_id: z.string().nullable(),
  title: z.string(),
  icon: z.string().nullable(),
  cover: z.string().nullable(),
  position: z.number().int(),
  is_favorite: z.number().int(),
  created_at: z.string(),
  updated_at: z.string(),
}).openapi("Page");

const BlockSchema = z.object({
  id: z.string(),
  page_id: z.string(),
  type: z.string(),
  content: z.string(),
  metadata: z.string(),
  position: z.number().int(),
  created_at: z.string(),
  updated_at: z.string(),
}).openapi("Block");

const IdParam = z.object({ id: z.string().openapi({ description: "Resource ID" }) });

// ── Pages: List ───────────────────────────────────────────────────

const listPages = createRoute({
  method: "get",
  path: "/api/pages",
  tags: ["Pages"],
  summary: "Get all pages (tree structure)",
  responses: {
    200: {
      description: "All pages",
      content: { "application/json": { schema: z.object({ pages: z.array(PageSchema) }) } },
    },
  },
});

app.openapi(listPages, async (c) => {
  const pages = await query<PageRow>("SELECT * FROM pages ORDER BY position ASC");
  return c.json({ pages }, 200);
});

// ── Pages: Get one with blocks ────────────────────────────────────

const getPage = createRoute({
  method: "get",
  path: "/api/pages/{id}",
  tags: ["Pages"],
  summary: "Get a page with its blocks",
  request: { params: IdParam },
  responses: {
    200: {
      description: "Page with blocks",
      content: {
        "application/json": {
          schema: z.object({ page: PageSchema, blocks: z.array(BlockSchema) }),
        },
      },
    },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
  },
});

app.openapi(getPage, async (c) => {
  const { id } = c.req.valid("param");
  const page = await get<PageRow>("SELECT * FROM pages WHERE id = ?", [id]);
  if (!page) return c.json({ error: "Page not found" }, 404);
  const blocks = await query<BlockRow>("SELECT * FROM blocks WHERE page_id = ? ORDER BY position ASC", [id]);
  return c.json({ page, blocks }, 200);
});

// ── Pages: Create ─────────────────────────────────────────────────

const createPage = createRoute({
  method: "post",
  path: "/api/pages",
  tags: ["Pages"],
  summary: "Create a new page",
  request: {
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({
            title: z.string().optional(),
            parent_id: z.string().nullable().optional(),
            icon: z.string().nullable().optional(),
          }),
        },
      },
    },
  },
  responses: {
    201: { description: "Created page", content: { "application/json": { schema: PageSchema } } },
    500: { description: "Server error", content: { "application/json": { schema: ErrorSchema } } },
  },
});

app.openapi(createPage, async (c) => {
  try {
    const body = c.req.valid("json");
    const title = body.title || "Untitled";
    const parentId = body.parent_id || null;
    const icon = body.icon || null;

    const maxPos = await get<{ max_pos: number }>(
      "SELECT COALESCE(MAX(position), -1) as max_pos FROM pages WHERE parent_id IS ?",
      [parentId]
    );
    const nextPos = (maxPos?.max_pos ?? -1) + 1;

    const result = await run(
      "INSERT INTO pages (title, parent_id, icon, position) VALUES (?, ?, ?, ?)",
      [title, parentId, icon, nextPos]
    );
    const inserted = await get<PageRow>("SELECT * FROM pages WHERE rowid = ?", [result.lastInsertRowid]);

    if (inserted) {
      await run(
        "INSERT INTO blocks (page_id, type, content, position) VALUES (?, 'paragraph', '', 0)",
        [inserted.id]
      );
    }

    return c.json(inserted!, 201);
  } catch (err: unknown) {
    return c.json({ error: (err as Error).message }, 500);
  }
});

// ── Pages: Update ─────────────────────────────────────────────────

const updatePage = createRoute({
  method: "patch",
  path: "/api/pages/{id}",
  tags: ["Pages"],
  summary: "Update a page",
  request: {
    params: IdParam,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({
            title: z.string().optional(),
            icon: z.string().nullable().optional(),
            cover: z.string().nullable().optional(),
            parent_id: z.string().nullable().optional(),
            position: z.number().int().optional(),
            is_favorite: z.number().int().optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: { description: "Updated page", content: { "application/json": { schema: PageSchema } } },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
    500: { description: "Server error", content: { "application/json": { schema: ErrorSchema } } },
  },
});

app.openapi(updatePage, async (c) => {
  try {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const existing = await get<PageRow>("SELECT * FROM pages WHERE id = ?", [id]);
    if (!existing) return c.json({ error: "Page not found" }, 404);

    const fields: string[] = [];
    const values: unknown[] = [];

    if (body.title !== undefined) { fields.push("title = ?"); values.push(body.title); }
    if (body.icon !== undefined) { fields.push("icon = ?"); values.push(body.icon); }
    if (body.cover !== undefined) { fields.push("cover = ?"); values.push(body.cover); }
    if (body.parent_id !== undefined) { fields.push("parent_id = ?"); values.push(body.parent_id); }
    if (body.position !== undefined) { fields.push("position = ?"); values.push(body.position); }
    if (body.is_favorite !== undefined) { fields.push("is_favorite = ?"); values.push(body.is_favorite); }

    if (fields.length > 0) {
      fields.push("updated_at = datetime('now')");
      values.push(id);
      await run(`UPDATE pages SET ${fields.join(", ")} WHERE id = ?`, values);
    }

    const updated = await get<PageRow>("SELECT * FROM pages WHERE id = ?", [id]);
    return c.json(updated!, 200);
  } catch (err: unknown) {
    return c.json({ error: (err as Error).message }, 500);
  }
});

// ── Pages: Delete ─────────────────────────────────────────────────

const deletePage = createRoute({
  method: "delete",
  path: "/api/pages/{id}",
  tags: ["Pages"],
  summary: "Delete a page and all its children",
  request: { params: IdParam },
  responses: {
    200: { description: "Success", content: { "application/json": { schema: OkSchema } } },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
  },
});

app.openapi(deletePage, async (c) => {
  const { id } = c.req.valid("param");
  const result = await run("DELETE FROM pages WHERE id = ?", [id]);
  if (result.changes === 0) return c.json({ error: "Page not found" }, 404);
  return c.json({ ok: true }, 200);
});

// ── Blocks: Update all blocks for a page (bulk save) ──────────────

const saveBlocks = createRoute({
  method: "put",
  path: "/api/pages/{id}/blocks",
  tags: ["Blocks"],
  summary: "Replace all blocks for a page",
  request: {
    params: IdParam,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({
            blocks: z.array(z.object({
              id: z.string().optional(),
              type: z.string(),
              content: z.string(),
              metadata: z.string().optional(),
            })),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "Saved blocks",
      content: { "application/json": { schema: z.object({ blocks: z.array(BlockSchema) }) } },
    },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
    500: { description: "Server error", content: { "application/json": { schema: ErrorSchema } } },
  },
});

app.openapi(saveBlocks, async (c) => {
  try {
    const { id } = c.req.valid("param");
    const page = await get<PageRow>("SELECT id FROM pages WHERE id = ?", [id]);
    if (!page) return c.json({ error: "Page not found" }, 404);

    const { blocks } = c.req.valid("json");

    await run("DELETE FROM blocks WHERE page_id = ?", [id]);
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      await run(
        "INSERT INTO blocks (id, page_id, type, content, metadata, position) VALUES (?, ?, ?, ?, ?, ?)",
        [b.id || null, id, b.type, b.content, b.metadata || "{}", i]
      );
    }

    const saved = await query<BlockRow>("SELECT * FROM blocks WHERE page_id = ? ORDER BY position ASC", [id]);
    return c.json({ blocks: saved }, 200);
  } catch (err: unknown) {
    return c.json({ error: (err as Error).message }, 500);
  }
});

// ── Blocks: Create a single block ─────────────────────────────────

const createBlock = createRoute({
  method: "post",
  path: "/api/pages/{id}/blocks",
  tags: ["Blocks"],
  summary: "Add a block to a page",
  request: {
    params: IdParam,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({
            type: z.string(),
            content: z.string().optional(),
            metadata: z.string().optional(),
            position: z.number().int().optional(),
          }),
        },
      },
    },
  },
  responses: {
    201: { description: "Created block", content: { "application/json": { schema: BlockSchema } } },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
    500: { description: "Server error", content: { "application/json": { schema: ErrorSchema } } },
  },
});

app.openapi(createBlock, async (c) => {
  try {
    const { id } = c.req.valid("param");
    const page = await get<PageRow>("SELECT id FROM pages WHERE id = ?", [id]);
    if (!page) return c.json({ error: "Page not found" }, 404);

    const body = c.req.valid("json");
    const maxPos = await get<{ max_pos: number }>(
      "SELECT COALESCE(MAX(position), -1) as max_pos FROM blocks WHERE page_id = ?", [id]
    );
    const position = body.position ?? ((maxPos?.max_pos ?? -1) + 1);

    await run("UPDATE blocks SET position = position + 1 WHERE page_id = ? AND position >= ?", [id, position]);

    const result = await run(
      "INSERT INTO blocks (page_id, type, content, metadata, position) VALUES (?, ?, ?, ?, ?)",
      [id, body.type, body.content || "", body.metadata || "{}", position]
    );

    const inserted = await get<BlockRow>("SELECT * FROM blocks WHERE rowid = ?", [result.lastInsertRowid]);
    return c.json(inserted!, 201);
  } catch (err: unknown) {
    return c.json({ error: (err as Error).message }, 500);
  }
});

// ── Blocks: Update single block ───────────────────────────────────

const updateBlock = createRoute({
  method: "patch",
  path: "/api/blocks/{id}",
  tags: ["Blocks"],
  summary: "Update a block",
  request: {
    params: IdParam,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({
            type: z.string().optional(),
            content: z.string().optional(),
            metadata: z.string().optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: { description: "Updated block", content: { "application/json": { schema: BlockSchema } } },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
    500: { description: "Server error", content: { "application/json": { schema: ErrorSchema } } },
  },
});

app.openapi(updateBlock, async (c) => {
  try {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");

    const existing = await get<BlockRow>("SELECT * FROM blocks WHERE id = ?", [id]);
    if (!existing) return c.json({ error: "Block not found" }, 404);

    const fields: string[] = [];
    const values: unknown[] = [];

    if (body.type !== undefined) { fields.push("type = ?"); values.push(body.type); }
    if (body.content !== undefined) { fields.push("content = ?"); values.push(body.content); }
    if (body.metadata !== undefined) { fields.push("metadata = ?"); values.push(body.metadata); }

    if (fields.length > 0) {
      fields.push("updated_at = datetime('now')");
      values.push(id);
      await run(`UPDATE blocks SET ${fields.join(", ")} WHERE id = ?`, values);
    }

    const updated = await get<BlockRow>("SELECT * FROM blocks WHERE id = ?", [id]);
    return c.json(updated!, 200);
  } catch (err: unknown) {
    return c.json({ error: (err as Error).message }, 500);
  }
});

// ── Blocks: Delete ────────────────────────────────────────────────

const deleteBlock = createRoute({
  method: "delete",
  path: "/api/blocks/{id}",
  tags: ["Blocks"],
  summary: "Delete a block",
  request: { params: IdParam },
  responses: {
    200: { description: "Success", content: { "application/json": { schema: OkSchema } } },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
  },
});

app.openapi(deleteBlock, async (c) => {
  const { id } = c.req.valid("param");
  const result = await run("DELETE FROM blocks WHERE id = ?", [id]);
  if (result.changes === 0) return c.json({ error: "Block not found" }, 404);
  return c.json({ ok: true }, 200);
});

// ── Assets (R2) ───────────────────────────────────────────────────

const ALLOWED_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
]);
const MAX_ASSET_BYTES = 15 * 1024 * 1024;

app.get("/api/assets/:key", async (c) => {
  const bucket = c.env.UPLOADS;
  if (!bucket) return c.json({ error: "Storage not configured" }, 503);
  const key = c.req.param("key");
  const obj = await bucket.get(key);
  if (!obj) return c.json({ error: "Asset not found" }, 404);
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Content-Security-Policy", "sandbox");
  const ct = (headers.get("content-type") || "").toLowerCase();
  if (ct.includes("svg") || ct.includes("html")) {
    headers.set("Content-Disposition", "attachment");
  }
  return new Response(obj.body, { headers });
});

app.post("/api/assets", async (c) => {
  const bucket = c.env.UPLOADS;
  if (!bucket) return c.json({ error: "Storage not configured" }, 503);
  const form = await c.req.formData().catch(() => null);
  const file = form?.get("file");
  if (!file || typeof file === "string") {
    return c.json({ error: "Missing image file" }, 400);
  }
  const ct = (file.type || "").split(";")[0].trim().toLowerCase();
  if (!ALLOWED_IMAGE_TYPES.has(ct)) {
    return c.json({ error: "Unsupported image type" }, 400);
  }
  if (file.size > MAX_ASSET_BYTES) {
    return c.json({ error: "Image exceeds 15 MB limit" }, 413);
  }
  const url = await makeUploader(bucket)(
    file.name || "image.png",
    new Uint8Array(await file.arrayBuffer()),
    ct,
  );
  if (!url) return c.json({ error: "Failed to store asset" }, 500);
  return c.json({ url }, 201);
});

// ── Notion Import ─────────────────────────────────────────────────

function makeUploader(bucket: R2Bucket | undefined): AssetUploader {
  return async (filename, bytes, contentType) => {
    if (!bucket) return null;
    const ct = contentType.split(";")[0].trim().toLowerCase();
    if (!ALLOWED_IMAGE_TYPES.has(ct)) return null;
    const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-80);
    const key = `${crypto.randomUUID().slice(0, 12)}-${safeName}`;
    await bucket.put(key, bytes, { httpMetadata: { contentType: ct } });
    return `/api/assets/${encodeURIComponent(key)}`;
  };
}

async function insertImportedPages(
  db: D1Database,
  pages: ImportedPage[],
  existingIdMap?: Record<string, string>,
): Promise<{
  pagesCreated: number;
  blocksCreated: number;
  firstPageId: string | null;
  idMap: Record<string, string>;
}> {
  const idMap: Record<string, string> = { ...(existingIdMap ?? {}) };
  let pagesCreated = 0;
  let blocksCreated = 0;
  let firstPageId: string | null = null;

  const stmts: D1PreparedStatement[] = [];
  const flush = async () => {
    if (stmts.length === 0) return;
    await db.batch(stmts.splice(0, stmts.length));
  };

  for (let pIdx = 0; pIdx < pages.length; pIdx++) {
    const page = pages[pIdx];
    const newId = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
    const parentId = page.parentTempId ? (idMap[page.parentTempId] ?? null) : null;

    stmts.push(
      db
        .prepare("INSERT INTO pages (id, parent_id, title, icon, position) VALUES (?, ?, ?, ?, ?)")
        .bind(newId, parentId, page.title || "Untitled", page.icon ?? null, pIdx),
    );
    idMap[page.tempId] = newId;
    if (!firstPageId) firstPageId = newId;
    pagesCreated++;

    for (let idx = 0; idx < page.blocks.length; idx++) {
      const b = page.blocks[idx];
      const blockId = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
      stmts.push(
        db
          .prepare(
            "INSERT INTO blocks (id, page_id, type, content, metadata, position) VALUES (?, ?, ?, ?, ?, ?)",
          )
          .bind(blockId, newId, b.type, b.content, JSON.stringify(b.metadata ?? {}), idx),
      );
      blocksCreated++;
      if (stmts.length >= 50) await flush();
    }
    if (stmts.length >= 50) await flush();
  }
  await flush();

  return { pagesCreated, blocksCreated, firstPageId, idMap };
}

// Batched page insert for client-side parsed Notion ZIP exports.
app.post("/api/import/notion/pages", async (c) => {
  try {
    const body = (await c.req.json().catch(() => null)) as {
      pages?: ImportedPage[];
      idMap?: Record<string, string>;
    } | null;
    if (!body || !Array.isArray(body.pages) || body.pages.length === 0) {
      return c.json({ error: "Provide a non-empty pages array" }, 400);
    }
    const result = await insertImportedPages(c.env.DB, body.pages.slice(0, 25), body.idMap);
    return c.json({ ok: true, ...result }, 200);
  } catch (err: unknown) {
    return c.json({ error: (err as Error).message || "Failed to import pages" }, 500);
  }
});

app.post("/api/import/notion/api/list", async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as { token?: string; query?: string };
    const resolved = await resolveOpenDocsNotionClient({
      explicitToken: body.token,
      credentials: c.env.CREDENTIALS,
      orgId: c.req.header("x-clawnify-org-id") ?? null,
    });
    if (!resolved) {
      return c.json({ connected: false, source: null, pages: [] }, 200);
    }
    const pages = await listNotionPagesApi(resolved.client, body.query);
    return c.json({ connected: true, source: resolved.source, pages }, 200);
  } catch (err: unknown) {
    return c.json({ error: (err as Error).message || "Failed to list Notion pages" }, 502);
  }
});

app.post("/api/import/notion/api/import", async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as {
      token?: string;
      pageIds?: string[];
      idMap?: Record<string, string>;
    };
    const resolved = await resolveOpenDocsNotionClient({
      explicitToken: body.token,
      credentials: c.env.CREDENTIALS,
      orgId: c.req.header("x-clawnify-org-id") ?? null,
    });
    const pageIds = Array.isArray(body.pageIds) ? body.pageIds.slice(0, 5) : [];
    if (!resolved) {
      return c.json({ error: "Connect Notion in Clawnify Settings or provide an integration token" }, 400);
    }
    if (pageIds.length === 0) {
      return c.json({ error: "Provide at least one pageId" }, 400);
    }
    const uploader = makeUploader(c.env.UPLOADS);
    const pages: ImportedPage[] = [];
    let imagesUploaded = 0;
    for (const id of pageIds) {
      const res = await fetchNotionPageForOpenDocs(resolved.client, id, uploader);
      pages.push(res.page);
      imagesUploaded += res.imagesUploaded;
    }
    const result = await insertImportedPages(c.env.DB, pages, body.idMap);
    return c.json({ ok: true, ...result, imagesUploaded }, 200);
  } catch (err: unknown) {
    return c.json({ error: (err as Error).message || "Failed to import Notion pages" }, 502);
  }
});

export default app;
