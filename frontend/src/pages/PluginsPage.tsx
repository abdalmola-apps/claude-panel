import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { useStore } from "../lib/store";
import type { CatalogEntry, CliResult, InstalledPlugin, McpServer } from "../lib/types";
import { ClaudeAiSyncRow } from "../components/ClaudeAiSyncRow";
import { Card, Pager, paginate, Row, Segmented, Toggle, useConfirm } from "../components/ui";
import { useT } from "../lib/i18n";

const PAGE = 10;
// Loaded by Claude Code itself, not installed from a marketplace: the CLI can't update or uninstall them.
const UNMANAGED = new Set(["builtin", "synced", "inline", "skills-dir"]);

type CardId = "installed" | "install" | "marketplaces";
interface CliRun { card: CardId; label: string; result: CliResult }
interface Cli {
  busy: string | null;
  last: CliRun | null;
  run: (card: CardId, id: string, label: string, fn: () => Promise<CliResult>) => Promise<void>;
  clear: () => void;
}

// Module-level because reload() swaps the whole page for a loading screen, which would drop the output.
let lastRun: CliRun | null = null;

const CLI_SCOPES = ["user", "project", "local"];
const marketplaceOf = (id: string) => id.slice(id.lastIndexOf("@") + 1);
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Settings file whose scope and folder the CLI must act on for this installation. */
const installPath = (p: InstalledPlugin): string | undefined =>
  p.scope === "user" ? undefined : `${p.projectPath}/.claude/settings${p.scope === "local" ? ".local" : ""}.json`;

function useScopeName() {
  const t = useT();
  return (path: string | undefined) => {
    if (!path) return t("user scope (all projects)", "نطاق المستخدم (كل المشاريع)");
    const folder = path.replace(/\/\.claude\/[^/]+$/, "").split("/").pop() ?? "";
    return path.endsWith("/settings.local.json")
      ? t(`local scope of ${folder}`, `النطاق المحلي للمشروع ${folder}`)
      : t(`project scope of ${folder}`, `نطاق المشروع ${folder}`);
  };
}

function useScopeBadge() {
  const t = useT();
  const labels: Record<string, string> = {
    user: t("user", "المستخدم"), project: t("project", "المشروع"), local: t("local", "محلي"),
    managed: t("managed", "مُدار"), synced: t("synced", "متزامن"), session: t("session", "الجلسة"),
  };
  return (scope: string) => labels[scope] ?? scope;
}

function useCli(): Cli {
  const t = useT();
  const { dirty, reload, toast } = useStore();
  const [busy, setBusy] = useState<string | null>(null);
  const [last, setLast] = useState<CliRun | null>(lastRun);
  const dirtyNow = useRef(dirty); // run() is also called from handlers that waited on a confirm
  dirtyNow.current = dirty;
  const show = (r: CliRun | null) => { lastRun = r; setLast(r); };

  const run: Cli["run"] = async (card, id, label, fn) => {
    // The CLI edits the same settings files; saving an older draft afterwards would undo its change.
    if (dirtyNow.current) { toast(t("Save or revert your settings changes first", "احفظ تغييرات الإعدادات أو تراجع عنها أولًا"), "err"); return; }
    setBusy(id); show(null);
    try {
      const result = await fn();
      show({ card, label, result });
      toast(result.ok ? t("Done", "تم") : t(`Exited ${result.code}`, `خروج ${result.code}`), result.ok ? "ok" : "err");
    } catch (e) {
      toast(t("Failed: ", "فشل: ") + errText(e), "err");
    }
    await reload(); // even on failure: a timed-out CLI run may already have changed the files
    setBusy(null);
  };
  return { busy, last, run, clear: () => show(null) };
}

/** Blocks the whole panel during a CLI run: an edit or a settings-file switch
 *  meanwhile would leave a stale draft that a later save writes over the CLI's change. */
function BusyDialog() {
  const t = useT();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog
      ref={ref}
      aria-label={t("Running the claude CLI", "جارٍ تشغيل claude CLI")}
      onCancel={(e) => e.preventDefault()}
      onKeyDown={(e) => { if (e.key === "Escape") e.preventDefault(); }}
      style={{ background: "var(--panel)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 10, padding: "16px 20px", fontSize: 13 }}
    >
      {t("Running the claude CLI… this can take up to 3 minutes.", "جارٍ تشغيل claude CLI… قد يستغرق ذلك حتى 3 دقائق.")}
    </dialog>
  );
}

export function PluginsPage() {
  const t = useT();
  const cli = useCli();
  const [installed, setInstalled] = useState<InstalledPlugin[] | null>(null);
  const [installedError, setInstalledError] = useState("");
  const [catalog, setCatalog] = useState<CatalogEntry[] | null>(null);
  const [catalogError, setCatalogError] = useState("");

  useEffect(() => {
    api.installedPlugins().then((r) => setInstalled(r.plugins)).catch((e) => setInstalledError(errText(e)));
    api.pluginCatalog().then((r) => { setCatalog(r.catalog); setCatalogError(r.error); }).catch((e) => setCatalogError(errText(e)));
  }, []);

  return (
    <div className="main-inner">
      <div className="page-head">
        <h1>{t("Plugins", "الإضافات")}</h1>
        <p>{t("Enable, update or remove installed plugins, install from a marketplace, and manage marketplace sources. Running sessions pick up changes after /reload-plugins or a restart.", "فعّل الإضافات المثبّتة أو حدّثها أو أزلها، وثبّت إضافات من متجر، وأدِر مصادر المتاجر. تلتقط الجلسات الجارية التغييرات بعد ‎/reload-plugins أو إعادة التشغيل.")}</p>
      </div>
      <fieldset disabled={!!cli.busy} aria-busy={!!cli.busy} style={{ border: 0, margin: 0, padding: 0, minInlineSize: 0 }}>
        <PluginsCard cli={cli} installed={installed} error={installedError} />
        <InstallCard cli={cli} installed={installed} catalog={catalog} error={catalogError} />
        <MarketplacesCard cli={cli} installed={installed} catalog={catalog} />
        <McpCard />
      </fieldset>
      {cli.busy && <BusyDialog />}
    </div>
  );
}

function CliOutput({ cli, card }: { cli: Cli; card: CardId }) {
  const t = useT();
  if (cli.last?.card !== card) return null;
  const { label, result } = cli.last;
  return (
    <div className="warn" role="status" style={{ marginTop: 10, background: result.ok ? "var(--allow-bg)" : "var(--deny-bg)", borderColor: result.ok ? "var(--allow)" : "var(--deny)", display: "block" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600, marginBottom: 4 }}>
        <span style={{ flex: 1 }}><bdi>{label}</bdi>: {result.ok ? t("success", "نجاح") : t(`exit ${result.code}`, `خروج ${result.code}`)}</span>
        <button type="button" className="btn ghost sm" onClick={cli.clear}>{t("Dismiss", "إخفاء")}</button>
      </div>
      <pre dir="ltr" style={{ margin: 0, whiteSpace: "pre-wrap", fontSize: 11.5, maxHeight: 160, overflow: "auto" }}>{(result.stdout + "\n" + result.stderr).trim() || t("(no output)", "(لا مُخرجات)")}</pre>
    </div>
  );
}

function Note({ children }: { children: React.ReactNode }) {
  return <div style={{ color: "var(--muted)", fontSize: 11.5, padding: "8px 0" }}>{children}</div>;
}

function PluginsCard({ cli, installed, error }: { cli: Cli; installed: InstalledPlugin[] | null; error: string }) {
  const t = useT();
  const { settings, scope, patch } = useStore();
  const { confirm, node } = useConfirm();
  const scopeName = useScopeName();
  const scopeBadge = useScopeBadge();
  const [q, setQ] = useState("");
  const [page, setPage] = useState(0);
  const [view, setView] = useState<"installed" | "builtin">("installed");
  const [keepData, setKeepData] = useState(false);
  const enabled = settings?.enabledPlugins ?? {};

  const ids = new Set((installed ?? []).map((p) => p.id));
  const rows: { id: string; install: InstalledPlugin | null }[] = [
    ...(installed ?? []).map((p) => ({ id: p.id, install: p })),
    ...Object.keys(enabled).filter((k) => !ids.has(k)).map((k) => ({ id: k, install: null })),
  ];
  const inView = rows.filter((r) => (marketplaceOf(r.id) === "builtin") === (view === "builtin"));
  const needle = q.trim().toLowerCase();
  const shown = inView.filter((r) => `${r.id} ${r.install?.displayName ?? ""}`.toLowerCase().includes(needle));
  const { slice, pageCount, page: p } = paginate(shown, page, PAGE);

  const uninstall = async (i: InstalledPlugin) => {
    const path = installPath(i);
    const where = scopeName(path);
    const last = (installed ?? []).filter((x) => x.id === i.id).length === 1;
    const effect = !last
      ? t("Its other installations and its saved data stay.", "تبقى تثبيتاتها الأخرى وبياناتها المحفوظة.")
      : keepData
        ? t("This is its last installation: its saved options and secrets are deleted, and its data folder is kept.", "هذا آخر تثبيت لها: ستُحذف خياراتها وأسرارها المحفوظة، ويبقى مجلد بياناتها.")
        : t("This is its last installation: its saved options, secrets and data are deleted too.", "هذا آخر تثبيت لها: ستُحذف أيضًا خياراتها وأسرارها وبياناتها المحفوظة.");
    if (!(await confirm(t(`Uninstall “${i.id}” from the ${where}? `, `إلغاء تثبيت “${i.id}” من ${where}؟ `) + effect, true))) return;
    await cli.run("installed", `un:${i.id}:${path}`, t(`Uninstall ${i.id}`, `إلغاء تثبيت ${i.id}`), () => api.uninstallPlugin(i.id, path, keepData));
  };

  return (
    <Card
      title={t("Installed plugins", "الإضافات المثبّتة")}
      sub={installed ? `${installed.filter((x) => marketplaceOf(x.id) !== "builtin").length}` : "…"}
      right={<input type="text" aria-label={t("Search installed plugins", "ابحث في الإضافات المثبّتة")} placeholder={t("Search…", "بحث…")} value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} style={{ width: 160 }} />}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <Segmented
          label={t("Plugin kind", "نوع الإضافة")}
          value={view}
          options={[{ value: "installed", label: t("Installed", "المثبّتة") }, { value: "builtin", label: t("Built-in", "المدمجة") }]}
          onChange={(v) => { setView(v); setPage(0); }}
        />
        <span style={{ color: "var(--muted)", fontSize: 11.5 }}>{t("Switches edit the selected settings: ", "تعدّل المفاتيح الإعدادات المحدّدة: ")}{scopeName(scope)}</span>
      </div>
      {error && <Note>{t("Could not list installed plugins; showing settings entries only. ", "تعذّر سرد الإضافات المثبّتة؛ تُعرض مدخلات الإعدادات فقط. ")}<span dir="ltr">{error}</span></Note>}
      {!installed && !error && <Note>{t("Loading installed plugins…", "جارٍ تحميل الإضافات المثبّتة…")}</Note>}
      {installed && shown.length === 0 && <Note>{needle ? t("No matches.", "لا نتائج مطابقة.") : t("No plugins installed.", "لا توجد إضافات مثبّتة.")}</Note>}
      {slice.map(({ id, install: i }) => {
        const mkt = marketplaceOf(id);
        const name = i?.displayName ?? id.slice(0, id.lastIndexOf("@"));
        const path = i ? installPath(i) : undefined;
        const actionable = !!i && !UNMANAGED.has(mkt) && i.reachable;
        const set: boolean | undefined = enabled[id];
        // Built-in and synced plugins load without an enabledPlugins entry; marketplace ones don't.
        const on = set ?? ((mkt === "builtin" || mkt === "synced") && !!i?.enabled);
        const updated = i?.lastUpdated?.slice(0, 10);
        return (
          <div className="plug" key={`${id}:${i?.scope}:${i?.projectPath ?? ""}`} style={{ flexWrap: "wrap" }}>
            <div className="meta" style={{ minWidth: 200 }}>
              <div className="nm">
                <bdi>{name}</bdi>
                {i && <span className="badge neutral" style={{ marginInlineStart: 6 }}>{scopeBadge(i.scope)}</span>}
                {!i && installed && <span className="badge ask" style={{ marginInlineStart: 6 }}>{set ? t("enabled, not installed", "مُفعّلة وغير مثبّتة") : t("not installed", "غير مثبّتة")}</span>}
              </div>
              <div className="src">
                {[`@${mkt}`, i && i.version !== "unknown" ? i.version : "", i?.projectPath?.split("/").pop(), updated && t(`updated ${updated}`, `حُدّثت ${updated}`), i?.hasUserConfig && t("has options", "لها خيارات")].filter(Boolean).map((part, n) => <span key={n}>{n > 0 && " · "}<bdi>{part}</bdi></span>)}
              </div>
              {i?.scope === "synced" && <div className="src">{t("Synced from claude.ai: remove it there, or switch it off here.", "متزامنة من claude.ai: أزِلها من هناك، أو أوقفها من هنا.")}</div>}
              {i && !i.reachable && (i.scope === "project" || i.scope === "local") && <div className="src">{t("The panel can’t update or remove this copy: its folder is missing, outside your home folder, or the home folder itself. Use the claude CLI.", "لا يمكن للوحة تحديث هذه النسخة أو إزالتها: مجلدها غير موجود، أو خارج مجلدك الرئيسي، أو هو المجلد الرئيسي نفسه. استخدم claude CLI.")}</div>}
              {i?.errors?.map((e) => <div key={e} className="src" style={{ color: "var(--deny)" }}><bdi>{e}</bdi></div>)}
              {i?.notes?.map((e) => <div key={e} className="src" style={{ color: "var(--ask)" }}><bdi>{e}</bdi></div>)}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
              <span style={{ display: "flex", alignItems: "center", gap: 6, color: "var(--muted)", fontSize: 11 }}>
                {set === undefined ? t("not set here", "غير محدّد هنا") : set ? t("on", "مُفعّل") : t("off", "مُعطّل")}
                <Toggle
                  label={t(`Enable ${id} in the ${scopeName(scope)}`, `تفعيل ${id} في ${scopeName(scope)}`)}
                  on={on}
                  onChange={(v) => patch((s) => { s.enabledPlugins = { ...(s.enabledPlugins ?? {}), [id]: v }; })}
                />
              </span>
              {i && actionable && (
                <>
                  <button type="button" className="btn sm" aria-label={t(`Update ${id}, ${scopeName(path)}`, `تحديث ${id}، ${scopeName(path)}`)} onClick={() => cli.run("installed", `up:${id}:${path}`, t(`Update ${id}`, `تحديث ${id}`), () => api.updatePlugin(id, path))}>
                    {cli.busy === `up:${id}:${path}` ? "…" : t("Update", "تحديث")}
                  </button>
                  <button type="button" className="btn danger sm" aria-label={t(`Uninstall ${id}, ${scopeName(path)}`, `إلغاء تثبيت ${id}، ${scopeName(path)}`)} onClick={() => uninstall(i)}>
                    {cli.busy === `un:${id}:${path}` ? "…" : t("Uninstall", "إلغاء التثبيت")}
                  </button>
                </>
              )}
            </div>
          </div>
        );
      })}
      <Pager page={p} pageCount={pageCount} onPage={setPage} />
      <CliOutput cli={cli} card="installed" />
      <Row title={t("Keep data when uninstalling", "الاحتفاظ بالبيانات عند إلغاء التثبيت")} desc={t("Leaves the plugin’s data folder on disk. Saved options and secrets are still deleted with the last installation.", "يُبقي مجلد بيانات الإضافة على القرص. تُحذف الخيارات والأسرار المحفوظة مع آخر تثبيت على أي حال.")}>
        <Toggle label={t("Keep data when uninstalling", "الاحتفاظ بالبيانات عند إلغاء التثبيت")} on={keepData} onChange={setKeepData} />
      </Row>
      <ClaudeAiSyncRow
        settingKey="syncClaudeAiPlugins"
        title={t("Sync plugins from claude.ai", "مزامنة الإضافات من claude.ai")}
        desc={t("Off stops downloading and loading them; in user settings, already downloaded ones also move to a .trash folder.", "الإيقاف يمنع تنزيلها وتحميلها؛ وفي إعدادات المستخدم تُنقل المنزَّلة مسبقًا إلى مجلد ‎.trash.")}
      />
      {node}
    </Card>
  );
}

function InstallCard({ cli, installed, catalog, error }: { cli: Cli; installed: InstalledPlugin[] | null; catalog: CatalogEntry[] | null; error: string }) {
  const t = useT();
  const { scope } = useStore();
  const scopeName = useScopeName();
  const scopeBadge = useScopeBadge();
  const [spec, setSpec] = useState("");
  const [mkt, setMkt] = useState("");
  const [q, setQ] = useState("");
  const [source, setSource] = useState("");
  const [page, setPage] = useState(0);

  const needle = q.trim().toLowerCase();
  const plugins = (catalog ?? [])
    .filter((c) => !source || c.marketplace === source)
    .flatMap((c) => c.plugins.map((p) => ({ ...p, marketplace: c.marketplace })))
    .filter((p) => !needle || `${p.key} ${p.description}`.toLowerCase().includes(needle));
  const { slice, pageCount, page: pg } = paginate(plugins, page, PAGE);
  const unreadable = (catalog ?? []).filter((c) => !c.readable).map((c) => c.marketplace);
  const install = (key: string) =>
    cli.run("install", `in:${key}`, t(`Install ${key}`, `تثبيت ${key}`), () => api.installPlugin(key, scope || undefined));

  return (
    <Card title={t("Add & install", "الإضافة والتثبيت")} sub={t("runs the claude CLI, then reloads", "يشغّل claude CLI ثم يعيد التحميل")}>
      <div className="row" style={{ paddingTop: 2 }}>
        <div className="label"><div className="t">{t("① Add a marketplace", "① أضِف متجرًا")}</div><div className="d">{t("GitHub ", "مستودع GitHub بصيغة ")}<code className="mono">owner/repo</code>{t(", an https:// or git URL, or a local path. Added at user scope.", "، أو رابط https:// أو git، أو مسار محلي. يُضاف في نطاق المستخدم.")}</div></div>
        <div className="control" style={{ gap: 6 }}>
          <input type="text" className="mono input-sm" style={{ width: 240 }} aria-label={t("Marketplace source", "مصدر المتجر")} placeholder="owner/repo" value={mkt} onChange={(e) => setMkt(e.target.value)} />
          <button type="button" className="btn primary sm" disabled={!mkt.trim()} onClick={() => cli.run("install", "mkt", t(`Add ${mkt.trim()}`, `إضافة ${mkt.trim()}`), () => api.addMarketplace(mkt.trim()))}>{cli.busy === "mkt" ? "…" : t("Add", "إضافة")}</button>
        </div>
      </div>

      <div style={{ padding: "10px 0 6px", color: "var(--muted)", fontSize: 11.5 }}>
        <b>{t("② Install a plugin", "② ثبّت إضافة")}</b>{" · "}{t("installs at the ", "يُثبَّت في ")}{scopeName(scope)}
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <input type="text" aria-label={t("Search marketplace plugins", "ابحث في إضافات المتاجر")} placeholder={t("Search by name or description…", "ابحث بالاسم أو الوصف…")} value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} style={{ maxWidth: 280 }} />
        <select className="input-sm" aria-label={t("Marketplace", "المتجر")} value={source} onChange={(e) => { setSource(e.target.value); setPage(0); }}>
          <option value="">{t("All marketplaces", "كل المتاجر")}</option>
          {(catalog ?? []).map((c) => <option key={c.marketplace} value={c.marketplace}>{c.marketplace} ({c.plugins.length})</option>)}
        </select>
      </div>
      {error && <Note>{t("Could not list marketplaces through the CLI; the list may be incomplete. ", "تعذّر سرد المتاجر عبر CLI؛ قد تكون القائمة ناقصة. ")}<span dir="ltr">{error}</span></Note>}
      {!catalog && !error && <Note>{t("Loading marketplaces…", "جارٍ تحميل المتاجر…")}</Note>}
      {unreadable.length > 0 && <Note>{t("No local plugin list for these marketplaces, install by spec below: ", "لا توجد قائمة إضافات محلية لهذه المتاجر، ثبّت عبر المواصفة أدناه: ")}{unreadable.join(", ")}</Note>}
      {catalog && plugins.length === 0 && <Note>{t("No matching plugins.", "لا توجد إضافات مطابقة.")}</Note>}
      {slice.map((p) => {
        const copies = (installed ?? []).filter((i) => i.id === p.key);
        const here = copies.some((i) => CLI_SCOPES.includes(i.scope) && (installPath(i) ?? "") === scope);
        return (
          <div className="plug" key={p.key}>
            <div className="meta">
              <div className="nm"><bdi>{p.name}</bdi> <span style={{ color: "var(--muted)", fontWeight: 400 }}><bdi>@{p.marketplace}</bdi></span></div>
              <div className="src"><bdi>{p.description}</bdi></div>
              {!here && copies.length > 0 && <div className="src">{t("Installed elsewhere: ", "مثبّتة في نطاق آخر: ")}{copies.map((i) => (CLI_SCOPES.includes(i.scope) ? scopeName(installPath(i)) : scopeBadge(i.scope))).join(", ")}</div>}
            </div>
            {here
              ? <span className="badge allow">{t("installed", "مثبّتة")}</span>
              : <button type="button" className="btn sm" aria-label={t(`Install ${p.key}`, `تثبيت ${p.key}`)} onClick={() => install(p.key)}>
                  {cli.busy === `in:${p.key}` ? t("installing…", "جارٍ التثبيت…") : t("Install", "تثبيت")}
                </button>}
          </div>
        );
      })}
      <Pager page={pg} pageCount={pageCount} onPage={setPage} />

      <div className="row" style={{ borderBlockStart: "1px solid var(--border)", marginTop: 6 }}>
        <div className="label"><div className="t">{t("…or install by spec", "…أو ثبّت عبر المواصفة")}</div><div className="d">{t("e.g. ", "مثال: ")}<code className="mono">test-data-cleaner@clouderps-ops</code></div></div>
        <div className="control" style={{ gap: 6 }}>
          <input type="text" className="mono input-sm" style={{ width: 240 }} aria-label={t("Plugin spec", "مواصفة الإضافة")} placeholder="name@marketplace" value={spec} onChange={(e) => setSpec(e.target.value)} />
          <button type="button" className="btn primary sm" disabled={!/^[\w.-]+@[\w.-]+$/.test(spec.trim())} onClick={() => install(spec.trim())}>{t("Install", "تثبيت")}</button>
        </div>
      </div>
      <CliOutput cli={cli} card="install" />
    </Card>
  );
}

function MarketplacesCard({ cli, installed, catalog }: { cli: Cli; installed: InstalledPlugin[] | null; catalog: CatalogEntry[] | null }) {
  const t = useT();
  const { settings, patch } = useStore();
  const { confirm, node } = useConfirm();
  const declared = settings?.extraKnownMarketplaces ?? {};
  const known = new Map((catalog ?? []).map((c) => [c.marketplace, c]));
  const names = [...new Set([...known.keys(), ...Object.keys(declared)])];

  const remove = async (name: string) => {
    const affected = [...new Set((installed ?? []).map((p) => p.id).filter((id) => marketplaceOf(id) === name))];
    const list = !installed
      ? t("The installed plugins could not be listed.", "تعذّر سرد الإضافات المثبّتة.")
      : affected.length
        ? t(`Plugins that will be uninstalled (${affected.length}): `, `الإضافات التي سيُلغى تثبيتها (${affected.length}): `) + affected.map((id) => id.slice(0, id.lastIndexOf("@"))).join(", ")
        : t("No plugins from it are installed now.", "لا توجد إضافات مثبّتة منه حاليًا.");
    if (!(await confirm(t(`Remove marketplace “${name}” from every scope? This uninstalls all plugins installed from it and deletes their saved options, secrets and data. To refresh it, use Update instead. `, `إزالة المتجر “${name}” من كل النطاقات؟ سيُلغى تثبيت كل الإضافات المثبّتة منه وتُحذف خياراتها وأسرارها وبياناتها المحفوظة. لتحديثه استخدم «تحديث» بدلًا من ذلك. `) + list, true))) return;
    await cli.run("marketplaces", `rm:${name}`, t(`Remove ${name}`, `إزالة ${name}`), () => api.removeMarketplace(name));
  };

  return (
    <Card title={t("Marketplaces", "متاجر الإضافات")} sub={catalog ? `${names.length}` : "…"}>
      <Note>{t("Update refreshes a marketplace’s plugin list only; installed plugins keep their versions until you update them.", "«تحديث» يجدّد قائمة إضافات المتجر فقط؛ تبقى الإضافات المثبّتة على إصداراتها حتى تحدّثها.")}</Note>
      {catalog && names.length === 0 && <Note>{t("None.", "لا شيء.")}</Note>}
      {names.map((k) => {
        const entry = known.get(k);
        const src = declared[k]?.source ?? {};
        const auto: unknown = declared[k]?.autoUpdate;
        return (
          <Row key={k} title={<span className="mono">{k}</span>} desc={<span className="mono">{entry?.location ?? src.repo ?? src.path ?? ""}</span>}>
            {k in declared && (
              <label style={{ display: "flex", alignItems: "center", gap: 6, color: "var(--muted)", fontSize: 11, whiteSpace: "nowrap" }}>
                {t("Auto-update", "تحديث تلقائي")}
                <select
                  className="input-sm"
                  aria-label={t(`Auto-update ${k}`, `التحديث التلقائي للمتجر ${k}`)}
                  value={auto === true ? "on" : auto === false ? "off" : ""}
                  onChange={(e) => {
                    const v = e.target.value;
                    patch((s) => {
                      const m = s.extraKnownMarketplaces?.[k];
                      if (!m) return;
                      if (v) m.autoUpdate = v === "on"; else delete m.autoUpdate;
                    });
                  }}
                >
                  <option value="">{t("Default", "افتراضي")}</option>
                  <option value="on">{t("On", "مُفعّل")}</option>
                  <option value="off">{t("Off", "مُعطّل")}</option>
                </select>
              </label>
            )}
            <span className="badge neutral">{entry?.sourceType ?? src.source ?? "?"}</span>
            {catalog && !entry && <span className="badge ask">{t("declared, not added", "معلَن وغير مُضاف")}</span>}
            {entry && <button type="button" className="btn sm" aria-label={t(`Update marketplace ${k}`, `تحديث المتجر ${k}`)} onClick={() => cli.run("marketplaces", `mu:${k}`, t(`Update ${k}`, `تحديث ${k}`), () => api.updateMarketplace(k))}>{cli.busy === `mu:${k}` ? "…" : t("Update", "تحديث")}</button>}
            <button type="button" className="btn danger sm" aria-label={t(`Remove marketplace ${k}`, `إزالة المتجر ${k}`)} onClick={() => remove(k)}>{cli.busy === `rm:${k}` ? "…" : t("Remove", "إزالة")}</button>
          </Row>
        );
      })}
      <CliOutput cli={cli} card="marketplaces" />
      {node}
    </Card>
  );
}

function McpCard() {
  const t = useT();
  const [servers, setServers] = useState<McpServer[] | null>(null);
  const [unreadable, setUnreadable] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [page, setPage] = useState(0);
  useEffect(() => {
    api.mcpServers().then((r) => { setServers(r.servers); setUnreadable(r.unreadable); }).catch((e) => setError(errText(e)));
  }, []);
  const { slice, pageCount, page: p } = paginate(servers ?? [], page, PAGE);
  const scopeBadge = useScopeBadge();
  return (
    <Card title={t("MCP servers", "خوادم MCP")} sub={servers ? `${servers.length}` : "…"}>
      <Note>
        {t("Read-only list from ", "قائمة للعرض فقط من ")}<code className="mono" dir="ltr">~/.claude.json</code>{t(" and each project’s ", " وملف ")}<code className="mono" dir="ltr">.mcp.json</code>{t(". Servers from plugins and claude.ai connectors are not included. Add or remove servers with ", " في كل مشروع. لا تشمل خوادم الإضافات ولا موصلات claude.ai. أضِف الخوادم أو أزِلها عبر ")}<code className="mono">claude mcp</code>.
      </Note>
      {error && <Note>{t("Could not load MCP servers: ", "تعذّر تحميل خوادم MCP: ")}<span dir="ltr">{error}</span></Note>}
      {unreadable.length > 0 && <Note>{t("Not valid JSON, skipped: ", "ليست JSON صالحة، تم تخطّيها: ")}<span className="mono" dir="ltr">{unreadable.join(", ")}</span></Note>}
      {servers?.length === 0 && <Note>{t("No MCP servers configured.", "لا توجد خوادم MCP مُهيّأة.")}</Note>}
      {slice.map((s) => (
        <Row key={`${s.scope}:${s.projectPath}:${s.name}`} title={<span className="mono">{s.name}</span>} desc={<span className="mono" title={s.projectPath || undefined}>{[s.target, s.project].filter(Boolean).join(" · ")}</span>}>
          <span className="badge neutral">{s.type}</span>
          <span className="badge neutral">{scopeBadge(s.scope)}</span>
        </Row>
      ))}
      <Pager page={p} pageCount={pageCount} onPage={setPage} />
    </Card>
  );
}
