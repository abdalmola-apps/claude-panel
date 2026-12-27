import { useState } from "react";
import { useT } from "../lib/i18n";
import { setAt } from "../lib/settingsPath";
import { useStore } from "../lib/store";
import { CommitNumber, ScopedToggle } from "./settingsFields";
import { Card, Row } from "./ui";

const DEFAULT_DAYS = 30;

export function MemorySettingsCard() {
  const { settings, patch, scope } = useStore();
  const t = useT();
  if (!settings) return null;
  const envOverride = settings.env?.CLAUDE_CODE_DISABLE_AUTO_MEMORY;
  const memTitle = t("Auto memory", "الذاكرة التلقائية");

  return (
    <Card title={t("Memory and sessions", "الذاكرة والجلسات")}>
      <Row
        title={memTitle}
        desc={<>
          {t("Claude saves notes for later sessions. Default on. Env CLAUDE_CODE_DISABLE_AUTO_MEMORY overrides this either way: 1 turns it off, 0 turns it on.", "يحفظ Claude ملاحظات للجلسات اللاحقة. مفعّلة افتراضيًا. يتجاوز المتغيّر CLAUDE_CODE_DISABLE_AUTO_MEMORY هذا الإعداد في الاتجاهين: 1 يوقفها و0 يفعّلها.")}
          {envOverride !== undefined && <><br /><b>{t(`This file sets it to ${envOverride}.`, `يضبطه هذا الملف على ${envOverride}.`)}</b></>}
        </>}
      >
        <ScopedToggle
          label={memTitle} value={settings.autoMemoryEnabled} def isProject={!!scope}
          onChange={(v) => patch((s) => setAt(s, ["autoMemoryEnabled"], v))}
        />
      </Row>
      <RetentionRow key={scope} />
    </Card>
  );
}

function RetentionRow() {
  const { settings, patch, scope } = useStore();
  const t = useT();
  // Wrapped, because "back to the default" is itself a pending undefined.
  const [pending, setPending] = useState<{ days: number | undefined } | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const current = settings?.cleanupPeriodDays;
  const title = t("Keep transcripts for", "مدة الاحتفاظ بسجلات الجلسات");

  const write = (days: number | undefined) => {
    patch((s) => setAt(s, ["cleanupPeriodDays"], days));
    setPending(null);
  };
  // A project file doesn't reveal the inherited value, so unset there is unknown.
  const effective = (d: number | undefined) => (d !== undefined && d >= 1 ? d : scope ? undefined : DEFAULT_DAYS);
  const commit = (days: number | undefined) => {
    const from = effective(current), to = effective(days);
    if (from === undefined || to === undefined || to < from) setPending({ days });
    else write(days);
  };

  return (
    <Row
      title={title}
      desc={<>
        {t("Days, at least 1. Default 30. Older transcripts are deleted without a message when a session starts; memory files are not.", "بالأيام، يوم واحد على الأقل. الافتراضي 30. تُحذف السجلات الأقدم دون إشعار عند بدء جلسة؛ ولا تُحذف ملفات الذاكرة.")}
        {" "}<code className="mono">cleanupPeriodDays</code>
        {/* not useConfirm(): it confirms by itself after 30s, and this deletes data */}
        {pending && (
          <div className="warn" role="alert" style={{ marginBlock: 8, alignItems: "center", flexWrap: "wrap" }}>
            <span style={{ flex: "1 1 180px" }}>
              {pending.days === undefined
                ? t("Clear this value? Transcripts older than the inherited or default period will be deleted.", "مسح هذه القيمة؟ ستُحذف السجلات الأقدم من المدة الموروثة أو الافتراضية.")
                : t(`Set to ${pending.days} days? Transcripts older than that will be deleted.`, `ضبط المدة على ${pending.days} يومًا؟ ستُحذف السجلات الأقدم من ذلك.`)}
            </span>
            <button type="button" className="btn danger sm" onClick={() => write(pending.days)}>{t("Apply", "تطبيق")}</button>
            <button type="button" className="btn ghost sm" onClick={() => { setPending(null); setResetKey((k) => k + 1); }}>{t("Cancel", "إلغاء")}</button>
          </div>
        )}
      </>}
    >
      <CommitNumber
        key={resetKey} label={title} min={1} width={110}
        value={current} placeholder={scope ? t("inherited", "موروث") : String(DEFAULT_DAYS)}
        onCommit={commit} onEdit={() => setPending(null)}
      />
    </Row>
  );
}
