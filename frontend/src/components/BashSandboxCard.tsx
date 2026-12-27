import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { useT } from "../lib/i18n";
import { setAt } from "../lib/settingsPath";
import { useStore } from "../lib/store";
import type { SystemInfo } from "../lib/types";
import { ScopedToggle, StringList } from "./settingsFields";
import { Card, Row } from "./ui";

/** Claude Code's own Bash sandbox (`sandbox` in settings.json). */
export function BashSandboxCard() {
  const { settings, patch, scope } = useStore();
  const t = useT();
  const [deps, setDeps] = useState<SystemInfo["sandboxDeps"]>(null);
  useEffect(() => { api.system().then((s) => setDeps(s.sandboxDeps)).catch(() => {}); }, []);
  if (!settings) return null;

  const isProject = !!scope;
  const sb = settings.sandbox ?? {};
  const set = (path: string[], value: unknown) => patch((s) => setAt(s, ["sandbox", ...path], value));
  const missing = deps
    ? [!deps.bwrap && "bubblewrap (bwrap)", !deps.socat && "socat"].filter(Boolean).join(", ")
    : "";

  const toggles: { key: "enabled" | "autoAllowBashIfSandboxed" | "allowUnsandboxedCommands" | "failIfUnavailable"; def: boolean; title: string; desc: string }[] = [
    {
      key: "enabled", def: false,
      title: t("Sandbox Bash commands", "عزل أوامر Bash"),
      desc: t("Limits which files and hosts shell commands can reach. Default off.", "يقيّد الملفات والمضيفين الذين تصل إليهم أوامر الصدفة. معطّل افتراضيًا."),
    },
    {
      key: "autoAllowBashIfSandboxed", def: false,
      title: t("Run sandboxed commands without a prompt", "تشغيل الأوامر المعزولة دون استئذان"),
      desc: t("Default off: your rules and permission mode decide.", "معطّل افتراضيًا: تقرّر قواعدك ووضع الصلاحيات."),
    },
    {
      key: "allowUnsandboxedCommands", def: true,
      title: t("Allow retry outside the sandbox", "السماح بإعادة المحاولة خارج العزل"),
      desc: t("Default on. Off is strict mode: only excluded commands run outside. Off in global settings overrides a project’s on.", "مفعّل افتراضيًا. الإيقاف هو الوضع الصارم: لا يعمل خارج العزل إلا الأوامر المستثناة. الإيقاف في الإعدادات العامة يتجاوز التفعيل في المشروع."),
    },
    {
      key: "failIfUnavailable", def: false,
      title: t("Require the sandbox", "اشتراط العزل"),
      desc: t("Default off: commands run unsandboxed if the sandbox can’t start. On: Claude Code exits at startup instead.", "معطّل افتراضيًا: تعمل الأوامر دون عزل إذا تعذّر بدؤه. عند التفعيل: يتوقف Claude Code عند بدء التشغيل بدلًا من ذلك."),
    },
  ];

  return (
    <Card title={t("Bash sandbox", "عزل Bash")} sub={t("OS-level limits on shell commands", "قيود على مستوى النظام لأوامر الصدفة")}>
      {missing && (
        <div className="warn" style={{ marginBlock: 8 }}>
          <span className="i">⚠</span>
          <span>{t(`Not installed: ${missing}. The sandbox can’t start on Linux without it.`, `غير مثبَّت: ${missing}. لا يمكن بدء العزل على Linux من دونه.`)}</span>
        </div>
      )}
      {toggles.map((x) => (
        <Row key={x.key} title={x.title} desc={<>{x.desc} <code className="mono">sandbox.{x.key}</code></>}>
          <ScopedToggle label={x.title} value={sb[x.key]} def={x.def} isProject={isProject} onChange={(v) => set([x.key], v)} />
        </Row>
      ))}
      <StringList
        title={t("Commands run outside the sandbox", "أوامر تعمل خارج العزل")}
        desc={<>{t("Bash rule syntax, such as", "بصيغة قواعد Bash، مثل")} <code className="mono">docker compose *</code>. {t("A bare name matches only the command with no arguments. Not a security boundary.", "الاسم وحده يطابق الأمر بلا وسائط فقط. ليست حدًّا أمنيًا.")}</>}
        values={sb.excludedCommands}
        onChange={(v) => set(["excludedCommands"], v)}
      />
      <StringList
        title={t("Extra writable paths", "مسارات إضافية قابلة للكتابة")}
        desc={t("On Linux the path must already exist.", "على Linux يجب أن يكون المسار موجودًا مسبقًا.")}
        values={sb.filesystem?.allowWrite}
        onChange={(v) => set(["filesystem", "allowWrite"], v)}
      />
      <StringList
        title={t("Paths commands can’t read", "مسارات لا يمكن للأوامر قراءتها")}
        values={sb.filesystem?.denyRead}
        onChange={(v) => set(["filesystem", "denyRead"], v)}
      />
      <StringList
        title={t("Allowed domains", "النطاقات المسموح بها")}
        desc={<><code className="mono">*.example.com</code> {t("covers subdomains only; list the apex domain separately. A :port suffix is optional.", "يشمل النطاقات الفرعية فقط؛ أضف النطاق الرئيسي على حدة. اللاحقة ‎:port اختيارية.")}</>}
        values={sb.network?.allowedDomains}
        onChange={(v) => set(["network", "allowedDomains"], v)}
      />
      <StringList
        title={t("Blocked domains", "النطاقات المحظورة")}
        values={sb.network?.deniedDomains}
        onChange={(v) => set(["network", "deniedDomains"], v)}
      />
      <div style={{ color: "var(--muted)", fontSize: 11.5, paddingBlock: 8 }}>
        {t("Lists combine with those in your other settings files.", "تُدمج القوائم مع نظيراتها في ملفات إعداداتك الأخرى.")}
      </div>
    </Card>
  );
}
