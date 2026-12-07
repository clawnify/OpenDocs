import { unzip, strFromU8 } from "fflate";

const RASTER_IMAGE_RE = /\.(png|jpe?g|gif|webp|avif)$/i;

export interface ClientImportedBlock {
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

export interface ClientImportedPage {
  tempId: string;
  parentTempId: string | null;
  title: string;
  icon: string | null;
  blocks: ClientImportedBlock[];
}

export function stripNotionId(segment: string): string {
  return segment
    .replace(/\s+[0-9a-f]{32}(_all)?$/i, "")
    .replace(/_all$/i, "")
    .trim();
}

function guessImageType(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".avif")) return "image/avif";
  return "application/octet-stream";
}

function unzipFiltered(
  bytes: Uint8Array,
  filter: (name: string) => boolean,
): Promise<Record<string, Uint8Array>> {
  return new Promise((resolve, reject) => {
    unzip(bytes, { filter: (f) => filter(f.name) }, (err, data) =>
      err ? reject(err) : resolve(data),
    );
  });
}

function csvToMarkdownTable(csv: string): string {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  const text = csv.replace(/^\uFEFF/, "");
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\r" && text[i + 1] === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      i++;
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  const nonEmpty = rows.filter((r) => r.some((c) => c.trim().length > 0));
  if (nonEmpty.length === 0) return "";

  const colCount = Math.max(...nonEmpty.map((r) => r.length));
  const esc = (s: string) => s.trim().replace(/\r?\n/g, " ").replace(/\|/g, "\\|");
  const padRow = (r: string[]) =>
    Array.from({ length: colCount }, (_, idx) => esc(r[idx] ?? ""));

  const header = padRow(nonEmpty[0]);
  const sep = Array.from({ length: colCount }, () => "---");
  const body = nonEmpty.slice(1).map(padRow);

  return [
    `| ${header.join(" | ")} |`,
    `| ${sep.join(" | ")} |`,
    ...body.map((r) => `| ${r.join(" | ")} |`),
  ].join("\n");
}

function markdownToBlocks(
  markdown: string,
  resolveImage: (rawSrc: string) => string | null,
): ClientImportedBlock[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: ClientImportedBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      i++;
      continue;
    }

    if (trimmed.startsWith("```")) {
      const lang = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      i++;
      blocks.push({
        type: "code",
        content: codeLines.join("\n"),
        metadata: lang ? { language: lang } : {},
      });
      continue;
    }

    if (
      trimmed.startsWith("|") &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
    ) {
      const tableLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        tableLines.push(lines[i].trim());
        i++;
      }
      blocks.push({ type: "table", content: tableLines.join("\n") });
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: "divider", content: "" });
      i++;
      continue;
    }

    const imgMatch = trimmed.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (imgMatch) {
      const alt = imgMatch[1].trim();
      const resolved = resolveImage(imgMatch[2].trim());
      if (resolved) {
        blocks.push({ type: "image", content: resolved, metadata: alt ? { alt } : {} });
      }
      i++;
      continue;
    }

    if (trimmed.startsWith("### ")) {
      blocks.push({ type: "heading_3", content: trimmed.slice(4).trim() });
      i++;
      continue;
    }
    if (trimmed.startsWith("## ")) {
      blocks.push({ type: "heading_2", content: trimmed.slice(3).trim() });
      i++;
      continue;
    }
    if (trimmed.startsWith("# ")) {
      blocks.push({ type: "heading_1", content: trimmed.slice(2).trim() });
      i++;
      continue;
    }

    const todoMatch = trimmed.match(/^[-*]\s+\[([ xX])\]\s+(.*)$/);
    if (todoMatch) {
      blocks.push({
        type: "todo",
        content: todoMatch[2],
        metadata: { checked: todoMatch[1].toLowerCase() === "x" },
      });
      i++;
      continue;
    }

    const bulletMatch = trimmed.match(/^[-*+]\s+(.*)$/);
    if (bulletMatch) {
      blocks.push({ type: "bulleted_list", content: bulletMatch[1] });
      i++;
      continue;
    }

    const numMatch = trimmed.match(/^\d+\.\s+(.*)$/);
    if (numMatch) {
      blocks.push({ type: "numbered_list", content: numMatch[1] });
      i++;
      continue;
    }

    if (trimmed.startsWith("> ")) {
      blocks.push({ type: "quote", content: trimmed.slice(2).trim() });
      i++;
      continue;
    }

    blocks.push({ type: "paragraph", content: trimmed });
    i++;
  }

  return blocks;
}

export async function importNotionZipClient(
  file: File,
  onStatus: (status: string) => void,
): Promise<{
  pagesCreated: number;
  blocksCreated: number;
  imagesUploaded: number;
  firstPageId: string | null;
}> {
  onStatus("Reading Notion export…");
  const isWanted = (n: string) => {
    if (n.startsWith("__MACOSX/") || n.split("/").some((s) => s.startsWith("."))) return false;
    const lower = n.toLowerCase();
    return (
      lower.endsWith(".md") ||
      lower.endsWith(".csv") ||
      lower.endsWith(".zip") ||
      RASTER_IMAGE_RE.test(lower)
    );
  };

  const rawEntries = await unzipFiltered(new Uint8Array(await file.arrayBuffer()), isWanted);
  const entries: Record<string, Uint8Array> = {};

  for (const [name, data] of Object.entries(rawEntries)) {
    if (name.toLowerCase().endsWith(".zip")) {
      try {
        const inner = await unzipFiltered(
          data,
          (n) =>
            !n.startsWith("__MACOSX/") &&
            !n.split("/").some((s) => s.startsWith(".")) &&
            (n.toLowerCase().endsWith(".md") ||
              n.toLowerCase().endsWith(".csv") ||
              RASTER_IMAGE_RE.test(n)),
        );
        for (const [innerName, innerData] of Object.entries(inner)) {
          if (innerData.length > 0) entries[innerName] = innerData;
        }
      } catch {
        // Ignore corrupt inner zip
      }
    } else if (data.length > 0) {
      entries[name] = data;
    }
  }

  const allPaths = Object.keys(entries);
  const docPaths = allPaths
    .filter((p) => p.toLowerCase().endsWith(".md") || p.toLowerCase().endsWith(".csv"))
    .sort((a, b) => a.localeCompare(b));

  if (docPaths.length === 0) {
    throw new Error("No Markdown pages or CSV databases found in this Notion export.");
  }

  const firstSeg = (n: string) => (n.includes("/") ? n.slice(0, n.indexOf("/")) : null);
  const roots = new Set(allPaths.map(firstSeg));
  const rootPrefix = roots.size === 1 && [...roots][0] !== null ? `${[...roots][0]}/` : "";

  // Upload raster images to R2 via POST /api/assets
  const imagePaths = allPaths.filter((p) => RASTER_IMAGE_RE.test(p));
  const assetUrlByPath = new Map<string, string>();
  let imagesUploaded = 0;

  for (let i = 0; i < imagePaths.length; i++) {
    onStatus(`Uploading image ${i + 1} / ${imagePaths.length}…`);
    const fullPath = imagePaths[i];
    const rel = fullPath.startsWith(rootPrefix) ? fullPath.slice(rootPrefix.length) : fullPath;
    const filename = rel.split("/").pop() || "image.png";
    const ct = guessImageType(filename);
    const bytes = entries[fullPath];
    const form = new FormData();
    form.append("file", new File([bytes.slice().buffer], filename, { type: ct }));
    try {
      const res = await fetch("/api/assets", { method: "POST", body: form });
      if (res.ok) {
        const { url } = (await res.json()) as { url?: string };
        if (url) {
          imagesUploaded++;
          assetUrlByPath.set(rel, url);
          assetUrlByPath.set(decodeURIComponent(rel), url);
          assetUrlByPath.set(filename, url);
        }
      }
    } catch {
      // Skip failed image rather than aborting the whole import
    }
  }

  // Build parent-first page tree
  const pageByKey = new Map<string, ClientImportedPage>();
  const ensureFolderPage = (folderPath: string): string => {
    if (pageByKey.has(folderPath)) return folderPath;
    const parts = folderPath.split("/");
    const title = stripNotionId(parts[parts.length - 1]) || "Folder";
    const parentPath = parts.length > 1 ? ensureFolderPage(parts.slice(0, -1).join("/")) : null;
    pageByKey.set(folderPath, {
      tempId: folderPath,
      parentTempId: parentPath,
      title,
      icon: "📁",
      blocks: [],
    });
    return folderPath;
  };

  for (const fullPath of docPaths) {
    const rel = fullPath.startsWith(rootPrefix) ? fullPath.slice(rootPrefix.length) : fullPath;
    const isCsv = rel.toLowerCase().endsWith(".csv");
    const rawText = strFromU8(entries[fullPath]);
    if (rawText.trim().length === 0) continue;

    const segments = rel.split("/").filter(Boolean);
    const filename = segments.pop() ?? "";
    const baseName = filename.replace(/\.(md|csv)$/i, "");
    const title = stripNotionId(baseName) || "Untitled";
    const dirPath = segments.join("/");
    const parentTempId = dirPath ? ensureFolderPage(dirPath) : null;
    const pageKey = dirPath ? `${dirPath}/${baseName}` : baseName;

    const resolveImage = (rawSrc: string): string | null => {
      if (/^https?:\/\//i.test(rawSrc)) return rawSrc;
      let decoded = rawSrc;
      try {
        decoded = decodeURIComponent(rawSrc);
      } catch {
        // keep raw
      }
      const candidates = [
        dirPath ? `${dirPath}/${decoded}` : decoded,
        decoded,
        decoded.split("/").pop() ?? "",
      ];
      for (const c of candidates) {
        const hit = assetUrlByPath.get(c);
        if (hit) return hit;
      }
      return null;
    };

    const blocks: ClientImportedBlock[] = isCsv
      ? [{ type: "table", content: csvToMarkdownTable(rawText) }]
      : markdownToBlocks(rawText, resolveImage);

    if (blocks[0]?.type === "heading_1" && blocks[0].content.trim() === title) {
      blocks.shift();
    }

    const existing = pageByKey.get(pageKey);
    if (existing) {
      existing.title = title;
      existing.icon = isCsv ? "📊" : null;
      existing.blocks = blocks;
    } else {
      pageByKey.set(pageKey, {
        tempId: pageKey,
        parentTempId,
        title,
        icon: isCsv ? "📊" : null,
        blocks,
      });
    }
  }

  // Topological sort (parents before children)
  const sorted: ClientImportedPage[] = [];
  const visited = new Set<string>();
  const visit = (key: string) => {
    if (visited.has(key)) return;
    visited.add(key);
    const page = pageByKey.get(key);
    if (!page) return;
    if (page.parentTempId && pageByKey.has(page.parentTempId)) visit(page.parentTempId);
    sorted.push(page);
  };
  for (const key of pageByKey.keys()) visit(key);

  // Send pages in batches of 15, carrying idMap across batches to keep parent_id links intact
  let idMap: Record<string, string> = {};
  let pagesCreated = 0;
  let blocksCreated = 0;
  let firstPageId: string | null = null;
  const BATCH = 15;

  for (let i = 0; i < sorted.length; i += BATCH) {
    const slice = sorted.slice(i, i + BATCH);
    onStatus(`Importing pages ${i + 1}–${Math.min(i + slice.length, sorted.length)} / ${sorted.length}…`);
    const res = await fetch("/api/import/notion/pages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pages: slice, idMap }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || "Failed to save imported pages");
    }
    pagesCreated += data.pagesCreated ?? 0;
    blocksCreated += data.blocksCreated ?? 0;
    if (!firstPageId && data.firstPageId) firstPageId = data.firstPageId;
    idMap = data.idMap ?? idMap;
  }

  return { pagesCreated, blocksCreated, imagesUploaded, firstPageId };
}
