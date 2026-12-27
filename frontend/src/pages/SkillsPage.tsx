import { useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";
import { useStore } from "../lib/store";
import type { Skill } from "../lib/types";
import { ClaudeAiSyncRow } from "../components/ClaudeAiSyncRow";
import { Card, Pager, paginate, Row, Segmented, useConfirm } from "../components/ui";
import { useT } from "../lib/i18n";

const PAGE = 12;

type Filter = "all" | "user" | "synced" | "command" | "off";

function VisibilitySelect({ name, value, onChange }: { name: string; value: string | undefined; onChange: (v: string | undefined) => void }) {
  const tr = useT();
  const { scope } = useStore();
  const options: [string, string][] = [
    // Outside user settings an absent key inherits, so an explicit "on" is needed to undo a user-level override.
    ...(scope
      ? [["", tr("Not set here", "غير محدّد هنا")], ["on", tr("On", "مُفعّلة")]] as [string, string][]
      : [["", tr("On", "مُفعّلة")]] as [string, string][]),
    ["name-only", tr("Name only", "الاسم فقط")],
    ["user-invocable-only", tr("User only", "المستخدم فقط")],
    ["off", tr("Off", "مُعطّلة")],
  ];
  const current = value === undefined || (!scope && value === "on") ? "" : value;
  return (
    <select className="input-sm" aria-label={tr(`Visibility of ${name}`, `ظهور ${name}`)} value={current} onChange={(e) => onChange(e.target.value || undefined)}>
      {!options.some(([v]) => v === current) && <option value={current}>{current} {tr("(custom)", "(مخصّص)")}</option>}
      {options.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
    </select>
  );
}

export function SkillsPage() {
  const { toast, settings, patch, scope, scopes, setScope, dirty } = useStore();
  const tr = useT();
  const { confirm, node: confirmNode } = useConfirm();
  const [skills, setSkills] = useState<Skill[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [page, setPage] = useState(0);
  const [loadError, setLoadError] = useState("");

  const load = async () => { setLoading(true); try { const r = await api.listSkills(); setSkills(r.skills); setLoadError(""); } catch (e) { setLoadError(e instanceof Error ? e.message : String(e)); } setLoading(false); };
  useEffect(() => { load(); }, []);
  useEffect(() => { setPage(0); }, [q, filter]);

  const del = async (s: Skill) => {
    if (!(await confirm(tr(`Delete skill “${s.name}”? The whole folder is backed up first, so it’s recoverable.`, `حذف المهارة “${s.name}”؟ يُنشأ نسخ احتياطي للمجلد بالكامل أولًا، لذا يمكن استرجاعها.`), true))) return;
    try { await api.deleteSkill(s.dir); toast(tr(`Deleted “${s.name}” (backed up)`, `تم حذف “${s.name}” (مع نسخة احتياطية)`), "ok"); await load(); }
    catch (e: any) { toast(tr("Delete failed: ", "فشل الحذف: ") + e.message, "err"); }
  };

  const overrides = settings?.skillOverrides ?? {};
  const plainKeys = useMemo(() => new Set(skills.filter((s) => s.source !== "synced").map((s) => s.key)), [skills]);
  // A bare-name entry that belongs to no other skill also counts for a synced one: edit it, don't add a second key.
  const keyOf = (s: Skill) =>
    s.source === "synced" && !(s.key in overrides) && s.name in overrides && !plainKeys.has(s.name) ? s.name : s.key;
  const setOverride = (key: string, v: string | undefined) => patch((d) => {
    const next = { ...(d.skillOverrides ?? {}) };
    if (v === undefined) delete next[key]; else next[key] = v;
    if (Object.keys(next).length) d.skillOverrides = next; else delete d.skillOverrides;
  });
  const usedKeys = new Set(skills.map(keyOf));
  const otherKeys = loading || loadError ? [] : Object.keys(overrides).filter((k) => !usedKeys.has(k));

  const t = q.trim().toLowerCase();
  const shown = useMemo(() => skills.filter((s) =>
    (filter === "all" || (filter === "off" ? overrides[keyOf(s)] === "off" : s.source === filter)) &&
    (!t || s.name.toLowerCase().includes(t) || s.description.toLowerCase().includes(t))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ), [skills, filter, t, settings]);

  const counts = { user: skills.filter((s) => s.source === "user").length, synced: skills.filter((s) => s.source === "synced").length, command: skills.filter((s) => s.source === "command").length };
  const sourceLabel = (s: string) => tr(s, { user: "مستخدم", synced: "متزامن", command: "أمر" }[s] ?? s);
  const { slice, pageCount, page: p } = paginate(shown, page, PAGE);

  return (
    <div className="main-inner">
      <div className="page-head">
        <h1>{tr("Skills", "المهارات")}</h1>
        <p>
          {tr("Skills under ", "المهارات ضمن ")}<code className="mono" dir="ltr">~/.claude/skills</code>{tr(" and commands under ", " والأوامر ضمن ")}<code className="mono" dir="ltr">~/.claude/commands</code>. {counts.user}{tr(" user · ", " مستخدم · ")}{counts.synced}{tr(" synced · ", " متزامن · ")}{counts.command}{tr(" commands. ", " أمر. ")}
          {tr("Turn individual synced skills on or off in your claude.ai skill settings. Some, such as pdf and xlsx, always sync: use the visibility control here for those.", "فعّل المهارات المتزامنة أو أوقفها كلًّا على حدة من إعدادات المهارات في claude.ai. بعضها، مثل pdf وxlsx، يتزامن دائمًا: استخدم التحكم في الظهور هنا لتلك المهارات.")}
        </p>
      </div>

      <Card title={tr("Settings for this page", "إعدادات هذه الصفحة")}>
        <Row title={tr("Settings file", "ملف الإعدادات")} desc={tr("Visibility and sync are written to this file. A file with higher precedence can still override it.", "يُكتب الظهور والمزامنة في هذا الملف. وقد يتجاوزه ملف ذو أولوية أعلى.")}>
          {/* Switching with an unsaved draft would lose it, or auto-save it into the other file. */}
          <select className="scope-select" disabled={dirty} title={dirty ? tr("Save or revert your changes first", "احفظ تغييراتك أو تراجع عنها أولًا") : undefined} aria-label={tr("Settings file", "ملف الإعدادات")} value={scope} onChange={(e) => setScope(e.target.value)}>
            {scopes.map((s) => <option key={s.id} value={s.kind === "user" ? "" : s.path}>{s.kind === "user" ? tr("Global (user)", "عام (المستخدم)") : s.label}</option>)}
          </select>
        </Row>
        <ClaudeAiSyncRow
          settingKey="syncClaudeAiSkills"
          title={tr("Sync skills from claude.ai", "مزامنة المهارات من claude.ai")}
          desc={tr("Off stops downloads and can move already downloaded skills to a .trash folder.", "الإيقاف يمنع التنزيل وقد ينقل المهارات المنزَّلة مسبقًا إلى مجلد ‎.trash.")}
        />
      </Card>

      <div style={{ display: "flex", gap: 10, marginBottom: 12, alignItems: "center", flexWrap: "wrap" }}>
        <input type="text" aria-label={tr("Search skills", "ابحث في المهارات")} placeholder={tr("Search skills by name or description…", "ابحث في المهارات بالاسم أو الوصف…")} value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 360 }} />
        <Segmented<Filter>
          label={tr("Filter skills", "تصفية المهارات")}
          value={filter}
          onChange={setFilter}
          options={[
            { value: "all", label: tr("all", "الكل") },
            { value: "user", label: tr("user", "المستخدم") },
            { value: "synced", label: tr("synced", "متزامن") },
            { value: "command", label: tr("command", "الأوامر") },
            { value: "off", label: tr("off", "مُعطّلة") },
          ]}
        />
      </div>

      <Card title={tr("Skills", "المهارات")} sub={loading ? "…" : `${shown.length} ${tr("shown", "معروضة")}`}>
        {loading && <div className="loading">{tr("Loading…", "جارٍ التحميل…")}</div>}
        {loadError && <div className="empty-state">{tr("Could not load skills: ", "تعذّر تحميل المهارات: ")}{loadError}</div>}
        {!loading && !loadError && shown.length === 0 && <div className="empty-state">{tr("No skills", "لا توجد مهارات")}{t ? tr(" match", " مطابِقة") : ""}.</div>}
        {slice.map((s) => (
          <div className="plug" key={s.path}>
            <div className="meta">
              <div className="nm">{s.name} <span className={"badge " + (s.source === "user" ? "ask" : "neutral")} style={{ marginInlineStart: 6 }}>{sourceLabel(s.source)}</span></div>
              <div className="src" style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: 560 }}>{s.description || <span style={{ opacity: 0.6 }}>{tr("no description", "لا يوجد وصف")}</span>}</div>
            </div>
            <VisibilitySelect name={s.name} value={overrides[keyOf(s)]} onChange={(v) => setOverride(keyOf(s), v)} />
            {s.source === "user" && <button type="button" className="btn danger sm" aria-label={tr(`Delete ${s.name}`, `حذف ${s.name}`)} onClick={() => del(s)}>{tr("Delete", "حذف")}</button>}
          </div>
        ))}
        <Pager page={p} pageCount={pageCount} onPage={setPage} />
      </Card>
      {otherKeys.length > 0 && (
        <Card title={tr("Other visibility entries", "مدخلات ظهور أخرى")} sub={`${otherKeys.length}`}>
          <div style={{ color: "var(--muted)", fontSize: 11.5, padding: "4px 0" }}>{tr("Entries in this settings file for skills this page does not list, such as bundled or project skills. They can still be in effect.", "مدخلات في ملف الإعدادات هذا لمهارات لا تعرضها هذه الصفحة، مثل المهارات المدمجة أو مهارات المشاريع. وقد تكون سارية المفعول.")}</div>
          {otherKeys.map((k) => (
            <Row key={k} title={<span className="mono">{k}</span>}>
              <VisibilitySelect name={k} value={overrides[k]} onChange={(v) => setOverride(k, v)} />
            </Row>
          ))}
        </Card>
      )}
      {confirmNode}
    </div>
  );
}
