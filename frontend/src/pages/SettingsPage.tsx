import { useMemo, useState } from "react";
import { useStore } from "../lib/store";
import { tildePath } from "../lib/util";
import { setAt } from "../lib/settingsPath";
import { BashSandboxCard } from "../components/BashSandboxCard";
import { MemorySettingsCard } from "../components/MemorySettingsCard";
import { InvalidEffort, ModelEffortCard } from "../components/ModelEffortCard";
import { CommitNumber } from "../components/settingsFields";
import { Card, Row, Segmented, Select, Toggle } from "../components/ui";
import { useT } from "../lib/i18n";

const MODE_LABEL: Record<string, string> = {
  default: "manual (default)",
  plan: "plan",
  auto: "auto",
  acceptEdits: "acceptEdits",
  bypassPermissions: "bypass",
  dontAsk: "dontAsk",
};

// Claude Code ignores these two when they come from a project or local file.
const USER_ONLY_MODES = ["auto", "bypassPermissions"];

export function SettingsPage() {
  const { settings, patch, meta, autoApply, scope, scopes,
    dataSaver, dataSaverPref, setDataSaverPref, online, effectiveType } = useStore();
  const t = useT();
  if (!settings || !meta) return null;
  const active = scopes.find((s) => (s.kind === "user" ? scope === "" : s.path === scope));
  const scopePath = active?.path || scope || "~/.claude/settings.json";
  const isProject = !!scope;

  const perms = settings.permissions ?? {};
  const env = settings.env ?? {};
  const mode = perms.defaultMode === "manual" ? "default" : perms.defaultMode ?? "";
  const modes = mode && !meta.modes.includes(mode) ? [...meta.modes, mode] : meta.modes;
  const effort = settings.effortLevel ?? "";
  const effortTitle = isProject ? t("Effort level", "مستوى الجهد") : t("Default effort (older models)", "مستوى الجهد الافتراضي (للنماذج الأقدم)");
  const modelWindows = Object.entries(settings.modelSettings ?? {}).filter(([, m]) => m?.autoCompactWindow !== undefined);

  return (
    <div className="main-inner">
      <div className="page-head">
        <h1>{t("Settings", "الإعدادات")} {isProject && <span className="badge ask" style={{ verticalAlign: "middle" }}>{active?.project} · {active?.kind}</span>}</h1>
        <p>
          {t("Editing", "تحرير")} <code className="mono">{tildePath(scopePath, meta.paths?.home)}</code>.
          {isProject ? t(" Project settings override your global ones for that project. ", " تتجاوز إعدادات المشروع إعداداتك العامة لهذا المشروع. ") : " "}
          {autoApply
            ? t("Auto-apply is on — edits save to disk automatically (backed up first).", "التطبيق التلقائي مُفعَّل — تُحفظ التعديلات على القرص تلقائيًا (بعد أخذ نسخة احتياطية أولًا).")
            : t("Changes stage as a draft — nothing hits disk until you Save.", "تُسجَّل التغييرات كمسودة — لا يُكتب شيء على القرص حتى تحفظ.")}
        </p>
      </div>

      <Card title={t("Core", "الأساسية")}>
        <Row
          title={t("Permission mode", "وضع الصلاحيات")}
          desc={<>
            {t("How tool calls are gated. bypass = no prompts (your CLAUDE.md stop-and-confirm still applies).", "كيفية ضبط استدعاءات الأدوات. bypass = بلا مطالبات (تبقى قاعدة التوقّف والتأكيد في CLAUDE.md سارية).")}{" "}
            {isProject
              ? t("Unset inherits from your other settings files. auto and bypass work only in Global settings.", "غير محدد: يُورَث من ملفات إعداداتك الأخرى. لا يعمل auto وbypass إلا في الإعدادات العامة.")
              : t("Unset means auto in the terminal and VS Code, or manual for claude -p, when disableAutoMode is set, or when auto is unavailable.", "غير محدد: auto في الطرفية وVS Code، أو manual مع claude -p أو عند ضبط disableAutoMode أو عندما لا يتوفّر auto.")}
            {isProject && USER_ONLY_MODES.includes(mode) && (
              <><br /><b style={{ color: "var(--ask)" }}>{t(`“${mode}” has no effect in this file. Set it in ~/.claude/settings.json.`, `لا أثر للقيمة «${mode}» في هذا الملف. اضبطها في ‎~/.claude/settings.json.`)}</b></>
            )}
          </>}
        >
          <Segmented
            label={t("Permission mode", "وضع الصلاحيات")}
            value={mode}
            options={[
              { value: "", label: t("(unset)", "(غير محدد)") },
              ...modes.map((m) => ({ value: m, label: MODE_LABEL[m] ?? m, disabled: isProject && USER_ONLY_MODES.includes(m) })),
            ]}
            onChange={(v) => patch((s) => setAt(s, ["permissions", "defaultMode"], v || undefined))}
          />
        </Row>
        <Row title={t("Model", "النموذج")} desc={t("Default model for the session. opusplan = Opus in plan mode, Sonnet otherwise. best = the same model as opus.", "النموذج الافتراضي للجلسة. opusplan = Opus في وضع التخطيط وSonnet فيما عداه. best = نموذج opus نفسه.")}>
          <Select
            label={t("Model", "النموذج")}
            value={settings.model ?? ""}
            options={[...meta.models, ...meta.sessionModels]}
            allowEmpty={t("(unset)", "(غير محدد)")}
            onChange={(v) => patch((s) => { if (v) s.model = v; else delete s.model; })}
          />
        </Row>
        <Row
          title={effortTitle}
          desc={<>
            {isProject
              ? t("Reasoning effort for every model without its own level below.", "جهد الاستدلال لكل نموذج ليس له مستوى خاص أدناه.")
              : t("Opus 5.5, Sonnet 5.5, Haiku 5.5, Fable 5.2 and newer ignore this in Global settings. Use Per-model effort below.", "تتجاهل Opus 5.5 وSonnet 5.5 وHaiku 5.5 وFable 5.2 والأحدث هذا المفتاح في الإعدادات العامة. استخدم مستوى الجهد لكل نموذج أدناه.")}
            {effort !== "" && !meta.settingsEfforts.includes(effort) && <><br /><InvalidEffort level={effort} /></>}
          </>}
        >
          <Select
            label={effortTitle}
            value={effort}
            options={meta.settingsEfforts}
            allowEmpty={t("(unset)", "(غير محدد)")}
            onChange={(v) => patch((s) => { if (v) s.effortLevel = v; else delete s.effortLevel; })}
          />
        </Row>
      </Card>

      <ModelEffortCard />

      <Card title={t("Auto-compact", "الضغط التلقائي")} sub={t("when the context window fills", "عند امتلاء نافذة السياق")}>
        <Row title={t("Enable auto-compact", "تفعيل الضغط التلقائي")} desc={t("Default is on. Off also disables idle compaction; /compact still works.", "التفعيل افتراضي. الإيقاف يُعطِّل أيضًا الضغط عند الخمول؛ لا يزال /compact يعمل.")}>
          <Toggle
            label={t("Enable auto-compact", "تفعيل الضغط التلقائي")}
            on={settings.autoCompactEnabled !== false}
            onChange={(v) => patch((s) => { s.autoCompactEnabled = v; })}
          />
        </Row>
        <Row title={t("Trigger threshold", "عتبة التشغيل")} desc={t("Percentage of the window at which it fires. It can’t raise the model’s own threshold. On 1M models, setting this also moves the default window from 400K to 1M unless you set a window below.", "النسبة المئوية من النافذة التي يبدأ عندها. لا يمكنها رفع عتبة النموذج نفسه. في نماذج 1M، ينقل ضبطها أيضًا النافذة الافتراضية من 400K إلى 1M ما لم تحدد نافذة أدناه.")}>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <CommitNumber
              key={scope} label={t("Trigger threshold (percent)", "عتبة التشغيل (بالمئة)")} min={1} max={100} width={110}
              value={env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE}
              placeholder={t("default", "الافتراضي")}
              onCommit={(n) => patch((s) => setAt(s, ["env", "CLAUDE_AUTOCOMPACT_PCT_OVERRIDE"], n === undefined ? undefined : String(n)))}
            />
            <span style={{ color: "var(--muted)" }}>%</span>
          </div>
        </Row>
        <Row title={t("Auto-compact window", "نافذة الضغط التلقائي")} desc={t("Token budget the % applies to (caps at the model's real context window).", "ميزانية الرموز التي تنطبق عليها النسبة (محدودة بنافذة السياق الفعلية للنموذج).")}>
          <CommitNumber
            key={scope} label={t("Auto-compact window (tokens)", "نافذة الضغط التلقائي (بالرموز)")} min={100000} step={10000} width={220}
            value={settings.autoCompactWindow}
            placeholder={t("auto (400K on 1M models)", "تلقائي (400K لنماذج 1M)")}
            onCommit={(n) => patch((s) => setAt(s, ["autoCompactWindow"], n))}
          />
        </Row>
        {modelWindows.map(([id, m]) => (
          <Row key={id} title={<span className="mono">{id}</span>} desc={t("Saved by /autocompact. Overrides the window above for this model.", "حُفظت بالأمر ‎/autocompact. تتجاوز النافذة أعلاه لهذا النموذج.")}>
            <code className="mono">{String(m.autoCompactWindow)}</code>
            <button
              type="button" className="btn ghost sm"
              aria-label={t(`Clear the window for ${id}`, `مسح نافذة النموذج ${id}`)}
              onClick={() => patch((s) => setAt(s, ["modelSettings", id, "autoCompactWindow"], undefined))}
            >{t("Clear", "مسح")}</button>
          </Row>
        ))}
      </Card>

      <MemorySettingsCard />

      <BashSandboxCard />

      <Card title={t("Panel data usage", "استهلاك بيانات اللوحة")} sub={t("for low or metered connections — stored in this browser, not settings.json", "للاتصالات الضعيفة أو المحدودة — يُحفظ في هذا المتصفح، لا في settings.json")}>
        <Row
          title={t("Data saver", "موفّر البيانات")}
          desc={<>
            {t(
              "Auto turns it on when the browser reports a slow or metered link. When on, the panel polls far less often and won’t auto-load the 3D office (~0.5 MB).",
              "يفعّله «تلقائي» عندما يبلّغ المتصفح عن اتصال بطيء أو محدود. عند التفعيل تقلّل اللوحة التحديث كثيرًا ولا تحمّل المكتب ثلاثي الأبعاد تلقائيًا (~0.5 ميغابايت)."
            )}
            <br />
            <span style={{ color: "var(--muted)" }}>
              {t("Now: ", "الحالة: ")}
              <b style={{ color: dataSaver ? "var(--accent)" : "var(--muted)" }}>{dataSaver ? t("ON", "مُفعّل") : t("off", "مُعطّل")}</b>
              {!online && <> · <b style={{ color: "var(--deny, #e05555)" }}>{t("offline", "غير متصل")}</b></>}
              {effectiveType && <> · {t("link", "الاتصال")}: <code className="mono">{effectiveType}</code></>}
            </span>
          </>}
        >
          <Segmented
            label={t("Data saver", "موفّر البيانات")}
            value={dataSaverPref}
            options={[
              { value: "auto", label: t("Auto", "تلقائي") },
              { value: "on", label: t("On", "تشغيل") },
              { value: "off", label: t("Off", "إيقاف") },
            ]}
            onChange={(v) => setDataSaverPref(v)}
          />
        </Row>
      </Card>

      <EnvCard env={env} />

      <RawCard />
    </div>
  );
}

function EnvCard({ env }: { env: Record<string, string> }) {
  const { patch } = useStore();
  const t = useT();
  const [nk, setNk] = useState("");
  const [nv, setNv] = useState("");
  const keys = Object.keys(env);
  return (
    <Card title={t("Environment variables", "متغيرات البيئة")} sub={t(`${keys.length} set`, `${keys.length} مُحدَّد`)}>
      {keys.length === 0 && <div style={{ color: "var(--muted)", padding: "8px 0" }}>{t("None set.", "لا شيء مُحدَّد.")}</div>}
      {keys.map((k) => (
        <div className="row" key={k}>
          <div className="label"><div className="t mono">{k}</div></div>
          <div className="control" style={{ gap: 6 }}>
            <input
              type="text" className="input-sm mono" style={{ width: 200 }}
              value={env[k]}
              onChange={(e) => patch((s) => { s.env = { ...(s.env ?? {}) }; s.env[k] = e.target.value; })}
            />
            <button className="btn ghost sm" onClick={() => patch((s) => { s.env = { ...(s.env ?? {}) }; delete s.env![k]; })}>×</button>
          </div>
        </div>
      ))}
      <div className="row">
        <div className="control" style={{ gap: 6, width: "100%", justifyContent: "flex-start" }}>
          <input type="text" className="input-sm mono" style={{ width: 220 }} placeholder={t("KEY", "المفتاح")} value={nk} onChange={(e) => setNk(e.target.value)} />
          <input type="text" className="input-sm mono" style={{ width: 180 }} placeholder={t("value", "القيمة")} value={nv} onChange={(e) => setNv(e.target.value)} />
          <button
            className="btn sm"
            disabled={!nk.trim()}
            onClick={() => { patch((s) => { s.env = { ...(s.env ?? {}) }; s.env[nk.trim()] = nv; }); setNk(""); setNv(""); }}
          >{t("+ add", "+ إضافة")}</button>
        </div>
      </div>
    </Card>
  );
}

function RawCard() {
  const { settings, patch, toast } = useStore();
  const t = useT();
  const [open, setOpen] = useState(false);
  const text = useMemo(() => JSON.stringify(settings, null, 2), [settings]);
  const [draft, setDraft] = useState(text);
  const [err, setErr] = useState<string | null>(null);

  return (
    <Card
      title={t("Raw settings.json", "settings.json الخام")}
      right={<button className="btn ghost sm" onClick={() => { setDraft(JSON.stringify(settings, null, 2)); setOpen((o) => !o); }}>{open ? t("Hide", "إخفاء") : t("Edit raw", "تحرير الخام")}</button>}
    >
      {!open ? (
        <div style={{ color: "var(--muted)", padding: "4px 0" }}>{t("Full-object escape hatch for keys this UI doesn’t surface. Validated before it’s applied to the draft.", "مَخرج للكائن الكامل للمفاتيح التي لا تُظهرها هذه الواجهة. يُتحقَّق منها قبل تطبيقها على المسودة.")}</div>
      ) : (
        <div>
          <textarea
            rows={16}
            value={draft}
            onChange={(e) => { setDraft(e.target.value); setErr(null); }}
            spellCheck={false}
          />
          {err && <div className="warn" style={{ marginTop: 8 }}><span className="i">⚠</span>{err}</div>}
          <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
            <button
              className="btn primary sm"
              onClick={() => {
                try {
                  const parsed = JSON.parse(draft);
                  patch((s) => { Object.keys(s).forEach((k) => delete (s as any)[k]); Object.assign(s, parsed); });
                  toast(t("Applied to draft — review and Save", "طُبِّق على المسودة — راجِع ثم احفظ"), "info");
                  setOpen(false);
                } catch (e: any) { setErr(t("Invalid JSON: ", "JSON غير صالح: ") + e.message); }
              }}
            >{t("Apply to draft", "تطبيق على المسودة")}</button>
            <span style={{ color: "var(--muted)", alignSelf: "center", fontSize: 11 }}>{t("Then Save in the top bar to write it.", "ثم احفظ من الشريط العلوي لكتابته.")}</span>
          </div>
        </div>
      )}
    </Card>
  );
}
