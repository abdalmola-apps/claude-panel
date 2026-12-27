import { useT } from "../lib/i18n";
import { setAt } from "../lib/settingsPath";
import { useStore } from "../lib/store";
import { Card, Row, Select } from "./ui";

/** Per-model effort levels (`modelSettings[id].effortLevel`). */
export function ModelEffortCard() {
  const { settings, patch, meta } = useStore();
  const t = useT();
  if (!settings || !meta) return null;
  const saved = settings.modelSettings ?? {};
  const ids = [...meta.currentModels, ...Object.keys(saved).filter((id) => !meta.currentModels.includes(id))];

  return (
    <Card title={t("Per-model effort", "مستوى الجهد لكل نموذج")} sub={t("what /effort saves", "ما يحفظه الأمر ‎/effort")}>
      {ids.map((id) => {
        const level = saved[id]?.effortLevel ?? "";
        const cap = saved[id]?.maxEffortLevel;
        const invalid = level !== "" && !meta.settingsEfforts.includes(level);
        return (
          <Row
            key={id}
            title={<span className="mono">{id}</span>}
            desc={(cap || invalid) && <>
              {cap && <>{t("Capped at", "الحد الأقصى")} <code className="mono">{cap}</code>. </>}
              {invalid && <InvalidEffort level={level} />}
            </>}
          >
            <Select
              label={t(`Effort for ${id}`, `مستوى الجهد للنموذج ${id}`)}
              value={level}
              options={meta.settingsEfforts}
              allowEmpty={t("(unset)", "(غير محدد)")}
              onChange={(v) => patch((s) => setAt(s, ["modelSettings", id, "effortLevel"], v || undefined))}
            />
          </Row>
        );
      })}
    </Card>
  );
}

export function InvalidEffort({ level }: { level: string }) {
  const t = useT();
  return (
    <span style={{ color: "var(--deny)" }}>
      {t(`“${level}” is not valid here.`, `القيمة «${level}» غير صالحة هنا.`)}{" "}
      {level === "max" && t("To keep max, set the environment variable CLAUDE_CODE_EFFORT_LEVEL=max.", "للإبقاء على max اضبط متغيّر البيئة CLAUDE_CODE_EFFORT_LEVEL=max.")}
    </span>
  );
}
