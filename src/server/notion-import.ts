const NOTION_API_BASE = "https://api.notion.com/v1";
const NOTION_VERSION = "2022-06-28";
const MAX_RATE_LIMIT_RETRIES = 2;

export interface ImportedBlock {
  type:
    | "paragraph"
    | "heading_1"
    | "heading_2"
    | "heading_3"
    | "bulleted_list"
    | "numbered_list"
    | "todo"
    | "toggle"
    | "code"
    | "quote"
    | "callout"
    | "divider"
    | "image"
    | "table";
  content: string;
  metadata?: Record<string, unknown>;
}

export interface ImportedPage {
  tempId: string;
  parentTempId: string | null;
  title: string;
  icon: string | null;
  blocks: ImportedBlock[];
}

export interface NotionApiPageSummary {
  id: string;
  title: string;
  icon: string | null;
  parentId: string | null;
  lastEditedTime: string | null;
}

export type AssetUploader = (
  filename: string,
  bytes: Uint8Array,
  contentType: string,
) => Promise<string | null>;

export interface CredentialBindingLike {
  getToken(service: string, orgId: string): Promise<string | null>;
  listConnected(orgId: string): Promise<string[]>;
  proxyRequest(
    service: string,
    orgId: string,
    request: {
      method: "GET" | "POST";
      endpoint: string;
      body?: unknown;
      parameters?: Array<{ name: string; value: string; in: "query" | "header" }>;
    },
  ): Promise<{ data: unknown; error: string | null; successful: boolean; rateLimited?: boolean; retryAfter?: number }>;
}

export interface NotionApiClient {
  request<T>(
    method: "GET" | "POST",
    path: string,
    opts?: { query?: Record<string, string>; body?: unknown },
  ): Promise<T>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function resolveOpenDocsNotionClient(opts: {
  explicitToken?: string | null;
  credentials?: CredentialBindingLike;
  orgId?: string | null;
}): Promise<{ client: NotionApiClient; source: "token" | "connection" } | null> {
  const token = opts.explicitToken?.trim();
  if (token) {
    return { source: "token", client: makeDirectNotionClient(token) };
  }

  if (opts.credentials && opts.orgId) {
    const connToken = await opts.credentials.getToken("notion", opts.orgId).catch(() => null);
    if (connToken) {
      return { source: "connection", client: makeDirectNotionClient(connToken) };
    }
    const connected = await opts.credentials.listConnected(opts.orgId).catch(() => [] as string[]);
    if (connected.includes("notion")) {
      const creds = opts.credentials;
      const org = opts.orgId;
      return {
        source: "connection",
        client: {
          async request<T>(
            method: "GET" | "POST",
            path: string,
            reqOpts?: { query?: Record<string, string>; body?: unknown },
          ): Promise<T> {
            const parameters: Array<{ name: string; value: string; in: "query" | "header" }> = [
              { name: "Notion-Version", value: NOTION_VERSION, in: "header" },
              ...Object.entries(reqOpts?.query ?? {}).map(([name, value]) => ({
                name,
                value,
                in: "query" as const,
              })),
            ];
            for (let attempt = 0; attempt <= MAX_RATE_LIMIT_RETRIES; attempt++) {
              const res = await creds.proxyRequest("notion", org, {
                method,
                endpoint: path.startsWith("/v1/") ? path : `/v1${path}`,
                ...(reqOpts?.body !== undefined ? { body: reqOpts.body } : {}),
                parameters,
              });
              if (res.rateLimited && attempt < MAX_RATE_LIMIT_RETRIES) {
                await sleep(Math.min((res.retryAfter ?? 1) * 1000, 3000));
                continue;
              }
              if (!res.successful) throw new Error(res.error || "Notion API request failed");
              return res.data as T;
            }
            throw new Error("Notion API rate limited");
          },
        },
      };
    }
  }

  return null;
}

function makeDirectNotionClient(token: string): NotionApiClient {
  return {
    async request<T>(
      method: "GET" | "POST",
      path: string,
      reqOpts?: { query?: Record<string, string>; body?: unknown },
    ): Promise<T> {
      const url = new URL(`${NOTION_API_BASE}${path}`);
      for (const [k, v] of Object.entries(reqOpts?.query ?? {})) {
        url.searchParams.set(k, v);
      }
      for (let attempt = 0; attempt <= MAX_RATE_LIMIT_RETRIES; attempt++) {
        const res = await fetch(url.toString(), {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            "Notion-Version": NOTION_VERSION,
            ...(reqOpts?.body !== undefined ? { "Content-Type": "application/json" } : {}),
          },
          ...(reqOpts?.body !== undefined ? { body: JSON.stringify(reqOpts.body) } : {}),
        });
        if (res.status === 429 && attempt < MAX_RATE_LIMIT_RETRIES) {
          const retry = Number(res.headers.get("retry-after") ?? "1");
          await sleep(Math.min(Math.max(retry, 0.5) * 1000, 3000));
          continue;
        }
        if (!res.ok) {
          let msg = `Notion API returned ${res.status}`;
          try {
            const err = (await res.json()) as { message?: string };
            if (err?.message) msg = err.message;
          } catch {
            // ignore
          }
          throw new Error(msg);
        }
        return (await res.json()) as T;
      }
      throw new Error("Notion API rate limited");
    },
  };
}

interface NotionRichText {
  plain_text?: string;
}

function plainText(items: unknown): string {
  if (!Array.isArray(items)) return "";
  return (items as NotionRichText[]).map((t) => t?.plain_text ?? "").join("");
}

export async function listNotionPagesApi(
  client: NotionApiClient,
  query?: string,
): Promise<NotionApiPageSummary[]> {
  const res = await client.request<{
    results?: Array<{
      id: string;
      last_edited_time?: string;
      icon?: { type?: string; emoji?: string } | null;
      parent?: { type?: string; page_id?: string };
      properties?: Record<string, { type?: string; title?: NotionRichText[] }>;
    }>;
  }>("POST", "/search", {
    body: {
      ...(query?.trim() ? { query: query.trim() } : {}),
      filter: { property: "object", value: "page" },
      sort: { direction: "descending", timestamp: "last_edited_time" },
      page_size: 100,
    },
  });

  return (res.results ?? []).map((p) => {
    let title = "Untitled";
    for (const prop of Object.values(p.properties ?? {})) {
      if (prop?.type === "title" && Array.isArray(prop.title)) {
        const t = plainText(prop.title).trim();
        if (t) {
          title = t;
          break;
        }
      }
    }
    return {
      id: p.id,
      title,
      icon: p.icon?.type === "emoji" ? (p.icon.emoji ?? null) : null,
      parentId: p.parent?.type === "page_id" ? (p.parent.page_id ?? null) : null,
      lastEditedTime: p.last_edited_time ?? null,
    };
  });
}

export async function fetchNotionPageForOpenDocs(
  client: NotionApiClient,
  pageId: string,
  uploadAsset: AssetUploader,
): Promise<{ page: ImportedPage; imagesUploaded: number }> {
  const pageObj = await client.request<{
    id: string;
    icon?: { type?: string; emoji?: string } | null;
    parent?: { type?: string; page_id?: string };
    properties?: Record<string, { type?: string; title?: NotionRichText[] }>;
  }>("GET", `/pages/${encodeURIComponent(pageId)}`);

  let title = "Untitled";
  for (const prop of Object.values(pageObj.properties ?? {})) {
    if (prop?.type === "title" && Array.isArray(prop.title)) {
      const t = plainText(prop.title).trim();
      if (t) {
        title = t;
        break;
      }
    }
  }

  const childrenRes = await client.request<{
    results?: Array<{ id: string; type: string; has_children?: boolean; [k: string]: unknown }>;
  }>("GET", `/blocks/${encodeURIComponent(pageId)}/children`, { query: { page_size: "100" } });

  const blocks: ImportedBlock[] = [];
  let imagesUploaded = 0;

  for (const b of childrenRes.results ?? []) {
    const data = (b[b.type] ?? {}) as Record<string, unknown>;
    const text = plainText(data.rich_text);

    switch (b.type) {
      case "heading_1":
        blocks.push({ type: "heading_1", content: text });
        break;
      case "heading_2":
        blocks.push({ type: "heading_2", content: text });
        break;
      case "heading_3":
        blocks.push({ type: "heading_3", content: text });
        break;
      case "paragraph":
        if (text) blocks.push({ type: "paragraph", content: text });
        break;
      case "bulleted_list_item":
        blocks.push({ type: "bulleted_list", content: text });
        break;
      case "numbered_list_item":
        blocks.push({ type: "numbered_list", content: text });
        break;
      case "to_do":
        blocks.push({ type: "todo", content: text, metadata: { checked: Boolean(data.checked) } });
        break;
      case "toggle":
        blocks.push({ type: "toggle", content: text });
        break;
      case "code":
        blocks.push({
          type: "code",
          content: text,
          metadata: typeof data.language === "string" ? { language: data.language } : {},
        });
        break;
      case "quote":
        blocks.push({ type: "quote", content: text });
        break;
      case "callout":
        blocks.push({ type: "callout", content: text });
        break;
      case "divider":
        blocks.push({ type: "divider", content: "" });
        break;
      case "image": {
        const fileObj = (data.file ?? data.external) as { url?: string } | undefined;
        const caption = plainText(data.caption);
        if (fileObj?.url && /^https:\/\//i.test(fileObj.url)) {
          let finalUrl = fileObj.url;
          // Download expiring Notion-hosted raster images into R2
          if (data.file) {
            try {
              const imgRes = await fetch(fileObj.url);
              if (imgRes.ok) {
                const ct = (imgRes.headers.get("content-type") || "image/png").split(";")[0].trim();
                if (ct.startsWith("image/") && ct !== "image/svg+xml") {
                  const ext = ct.split("/")[1] || "png";
                  const uploaded = await uploadAsset(
                    `notion-${b.id}.${ext}`,
                    new Uint8Array(await imgRes.arrayBuffer()),
                    ct,
                  );
                  if (uploaded) {
                    finalUrl = uploaded;
                    imagesUploaded++;
                  }
                }
              }
            } catch {
              // Fall back to original URL
            }
          }
          blocks.push({ type: "image", content: finalUrl, metadata: caption ? { alt: caption } : {} });
        }
        break;
      }
      case "table": {
        if (b.has_children) {
          const rowsRes = await client.request<{
            results?: Array<{ type: string; table_row?: { cells?: unknown[] } }>;
          }>("GET", `/blocks/${encodeURIComponent(b.id)}/children`, { query: { page_size: "100" } });
          const rows = (rowsRes.results ?? []).filter((r) => r.type === "table_row");
          if (rows.length > 0) {
            const mdRows = rows.map((r) => {
              const cells = (r.table_row?.cells ?? []).map((c) =>
                plainText(c).replace(/\|/g, "\\|").replace(/\r?\n/g, " "),
              );
              return `| ${cells.join(" | ")} |`;
            });
            const cols = (rows[0].table_row?.cells ?? []).length || 1;
            const sep = `| ${Array.from({ length: cols }, () => "---").join(" | ")} |`;
            blocks.push({ type: "table", content: [mdRows[0], sep, ...mdRows.slice(1)].join("\n") });
          }
        }
        break;
      }
      default:
        if (text) blocks.push({ type: "paragraph", content: text });
        break;
    }
  }

  return {
    page: {
      tempId: pageObj.id,
      parentTempId: pageObj.parent?.type === "page_id" ? (pageObj.parent.page_id ?? null) : null,
      title,
      icon: pageObj.icon?.type === "emoji" ? (pageObj.icon.emoji ?? null) : null,
      blocks,
    },
    imagesUploaded,
  };
}
