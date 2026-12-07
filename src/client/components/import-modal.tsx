import { useState, useRef } from "preact/hooks";
import { Upload, X, CheckCircle2, AlertCircle, Loader2 } from "lucide-preact";
import { importNotionZipClient } from "../lib/notion-zip";

interface NotionApiPage {
  id: string;
  title: string;
  icon: string | null;
}

interface ImportResult {
  pagesCreated: number;
  blocksCreated: number;
  imagesUploaded: number;
  firstPageId: string | null;
}

export function ImportModal({
  onClose,
  onImported,
}: {
  onClose: () => void;
  onImported: (firstPageId: string | null) => void;
}) {
  const [tab, setTab] = useState<"zip" | "api">("zip");
  const [busy, setBusy] = useState(false);
  const [statusText, setStatusText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // Notion API state
  const [token, setToken] = useState("");
  const [apiChecked, setApiChecked] = useState(false);
  const [apiPages, setApiPages] = useState<NotionApiPage[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const handleZip = async (file: File) => {
    if (!file.name.toLowerCase().endsWith(".zip")) {
      setError("Please select a .zip archive exported from Notion.");
      return;
    }
    setError(null);
    setBusy(true);
    setStatusText("Reading Notion export…");
    try {
      const res = await importNotionZipClient(file, setStatusText);
      setResult(res);
      onImported(res.firstPageId ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Import failed");
    } finally {
      setBusy(false);
      setStatusText("");
    }
  };

  const handleListApi = async (tokenOverride?: string) => {
    setError(null);
    setBusy(true);
    setStatusText("Loading Notion pages…");
    try {
      const res = await fetch("/api/import/notion/api/list", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(tokenOverride?.trim() ? { token: tokenOverride.trim() } : {}),
      });
      const data = await res.json().catch(() => ({}));
      setApiChecked(true);
      if (!res.ok) {
        setError(data.error || "Failed to list Notion pages");
        return;
      }
      const list = (data.pages ?? []) as NotionApiPage[];
      setApiPages(list);
      setSelectedIds(new Set(list.map((p) => p.id)));
      if (data.connected && list.length === 0) {
        setError("No accessible pages found in Notion.");
      }
    } catch {
      setError("Network error contacting Notion.");
    } finally {
      setBusy(false);
      setStatusText("");
    }
  };

  const handleImportApi = async () => {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    setError(null);
    setBusy(true);
    try {
      let idMap: Record<string, string> = {};
      let pagesCreated = 0;
      let blocksCreated = 0;
      let imagesUploaded = 0;
      let firstPageId: string | null = null;
      const BATCH = 3;

      for (let i = 0; i < ids.length; i += BATCH) {
        const slice = ids.slice(i, i + BATCH);
        setStatusText(`Importing ${i + 1}–${Math.min(i + slice.length, ids.length)} / ${ids.length}…`);
        const res = await fetch("/api/import/notion/api/import", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...(token.trim() ? { token: token.trim() } : {}),
            pageIds: slice,
            idMap,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setError(data.error || "Failed to import Notion pages");
          return;
        }
        pagesCreated += data.pagesCreated ?? 0;
        blocksCreated += data.blocksCreated ?? 0;
        imagesUploaded += data.imagesUploaded ?? 0;
        if (!firstPageId && data.firstPageId) firstPageId = data.firstPageId;
        idMap = data.idMap ?? idMap;
      }

      const finalResult = { pagesCreated, blocksCreated, imagesUploaded, firstPageId };
      setResult(finalResult);
      onImported(firstPageId);
    } catch {
      setError("Network error during import.");
    } finally {
      setBusy(false);
      setStatusText("");
    }
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0,0,0,0.45)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 1000,
      }}
      onClick={() => !busy && onClose()}
    >
      <div
        style={{
          background: "var(--bg, #fff)",
          color: "var(--text, #111)",
          borderRadius: "12px",
          width: "100%",
          maxWidth: "480px",
          padding: "20px",
          boxShadow: "0 20px 40px rgba(0,0,0,0.2)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "14px" }}>
          <h3 style={{ margin: 0, fontSize: "16px", fontWeight: 600 }}>Import from Notion</h3>
          <button
            type="button"
            onClick={() => !busy && onClose()}
            style={{ background: "none", border: "none", cursor: "pointer", padding: "4px", color: "inherit" }}
          >
            <X size={16} />
          </button>
        </div>

        {result ? (
          <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "14px" }}>
              <CheckCircle2 size={18} style={{ color: "#16a34a" }} />
              <span>
                Imported <strong>{result.pagesCreated}</strong> page{result.pagesCreated !== 1 ? "s" : ""},{" "}
                <strong>{result.blocksCreated}</strong> block{result.blocksCreated !== 1 ? "s" : ""}
                {result.imagesUploaded > 0 ? `, and ${result.imagesUploaded} image${result.imagesUploaded !== 1 ? "s" : ""}` : ""}.
              </span>
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <button
                type="button"
                onClick={onClose}
                style={{
                  padding: "7px 14px",
                  borderRadius: "6px",
                  border: "none",
                  background: "var(--text, #111)",
                  color: "var(--bg, #fff)",
                  cursor: "pointer",
                  fontSize: "13px",
                  fontWeight: 500,
                }}
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "4px", padding: "4px", borderRadius: "8px", background: "rgba(128,128,128,0.12)" }}>
              <button
                type="button"
                onClick={() => { setTab("zip"); setError(null); }}
                style={{
                  padding: "6px 10px",
                  borderRadius: "6px",
                  border: "none",
                  cursor: "pointer",
                  fontSize: "13px",
                  fontWeight: 500,
                  background: tab === "zip" ? "var(--bg, #fff)" : "transparent",
                  color: "inherit",
                }}
              >
                Export .zip
              </button>
              <button
                type="button"
                onClick={() => {
                  setTab("api");
                  setError(null);
                  if (!apiChecked && !busy) void handleListApi();
                }}
                style={{
                  padding: "6px 10px",
                  borderRadius: "6px",
                  border: "none",
                  cursor: "pointer",
                  fontSize: "13px",
                  fontWeight: 500,
                  background: tab === "api" ? "var(--bg, #fff)" : "transparent",
                  color: "inherit",
                }}
              >
                Connect Notion
              </button>
            </div>

            {tab === "zip" ? (
              <div
                onClick={() => !busy && fileRef.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  if (!busy && e.dataTransfer?.files?.[0]) void handleZip(e.dataTransfer.files[0]);
                }}
                style={{
                  border: "1.5px dashed rgba(128,128,128,0.4)",
                  borderRadius: "10px",
                  padding: "28px 16px",
                  textAlign: "center",
                  cursor: busy ? "wait" : "pointer",
                }}
              >
                {busy ? (
                  <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "8px" }}>
                    <Loader2 size={20} />
                    <span style={{ fontSize: "13px", opacity: 0.7 }}>{statusText || "Importing…"}</span>
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "6px" }}>
                    <Upload size={20} style={{ opacity: 0.7 }} />
                    <div style={{ fontSize: "14px", fontWeight: 500 }}>Drop Notion .zip or click to browse</div>
                    <div style={{ fontSize: "12px", opacity: 0.65 }}>
                      In Notion: Settings → Export → Markdown &amp; CSV. Nested pages, images, and CSV tables are imported.
                    </div>
                  </div>
                )}
                <input
                  ref={fileRef}
                  type="file"
                  accept=".zip"
                  style={{ display: "none" }}
                  onChange={(e) => {
                    const f = (e.target as HTMLInputElement).files?.[0];
                    if (f) void handleZip(f);
                    (e.target as HTMLInputElement).value = "";
                  }}
                />
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                {apiPages.length === 0 && (
                  <>
                    <div style={{ fontSize: "12px", opacity: 0.7 }}>
                      Connect Notion in Clawnify Settings, or paste a Notion internal integration token (<code>ntn_…</code>).
                    </div>
                    <div style={{ display: "flex", gap: "8px" }}>
                      <input
                        type="password"
                        value={token}
                        onInput={(e) => setToken((e.target as HTMLInputElement).value)}
                        placeholder="ntn_..."
                        style={{
                          flex: 1,
                          padding: "7px 10px",
                          borderRadius: "6px",
                          border: "1px solid rgba(128,128,128,0.3)",
                          background: "transparent",
                          color: "inherit",
                          fontSize: "13px",
                        }}
                      />
                      <button
                        type="button"
                        disabled={!token.trim() || busy}
                        onClick={() => void handleListApi(token)}
                        style={{
                          padding: "7px 12px",
                          borderRadius: "6px",
                          border: "none",
                          background: "var(--text, #111)",
                          color: "var(--bg, #fff)",
                          cursor: "pointer",
                          fontSize: "13px",
                          fontWeight: 500,
                        }}
                      >
                        {busy ? "Loading…" : "Load"}
                      </button>
                    </div>
                  </>
                )}

                {apiPages.length > 0 && (
                  <>
                    <div style={{ maxHeight: "200px", overflowY: "auto", border: "1px solid rgba(128,128,128,0.25)", borderRadius: "8px" }}>
                      {apiPages.map((p) => (
                        <label
                          key={p.id}
                          style={{ display: "flex", alignItems: "center", gap: "8px", padding: "7px 10px", fontSize: "13px", cursor: "pointer", borderBottom: "1px solid rgba(128,128,128,0.12)" }}
                        >
                          <input
                            type="checkbox"
                            checked={selectedIds.has(p.id)}
                            onChange={(e) => {
                              const checked = (e.target as HTMLInputElement).checked;
                              setSelectedIds((prev) => {
                                const next = new Set(prev);
                                if (checked) next.add(p.id);
                                else next.delete(p.id);
                                return next;
                              });
                            }}
                          />
                          <span>{p.icon ? `${p.icon} ` : ""}{p.title}</span>
                        </label>
                      ))}
                    </div>
                    <div style={{ display: "flex", justifyContent: "flex-end" }}>
                      <button
                        type="button"
                        disabled={selectedIds.size === 0 || busy}
                        onClick={() => void handleImportApi()}
                        style={{
                          padding: "7px 14px",
                          borderRadius: "6px",
                          border: "none",
                          background: "var(--text, #111)",
                          color: "var(--bg, #fff)",
                          cursor: "pointer",
                          fontSize: "13px",
                          fontWeight: 500,
                        }}
                      >
                        {busy ? statusText || "Importing…" : `Import ${selectedIds.size} page${selectedIds.size !== 1 ? "s" : ""}`}
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}

            {error && (
              <div style={{ display: "flex", alignItems: "flex-start", gap: "6px", color: "#dc2626", fontSize: "13px" }}>
                <AlertCircle size={15} style={{ flexShrink: 0, marginTop: "2px" }} />
                <span>{error}</span>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
