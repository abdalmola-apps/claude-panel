import { useStore } from "../lib/store";
import { useT } from "../lib/i18n";
import { Row, Toggle } from "./ui";

/** On/off for a claude.ai sync key. Unset means on, so On removes the key. */
export function ClaudeAiSyncRow({ settingKey, title, desc }: {
  settingKey: "syncClaudeAiSkills" | "syncClaudeAiPlugins";
  title: string;
  desc: string;
}) {
  const t = useT();
  const { settings, scope, patch } = useStore();
  const shared = scope.endsWith("/settings.json");
  return (
    <Row
      title={title}
      desc={shared ? t("Not available here: Claude Code ignores this key in a project’s shared settings.json. Pick the user or local settings.", "غير متاح هنا: يتجاهل Claude Code هذا المفتاح في ملف settings.json المشترك للمشروع. اختر إعدادات المستخدم أو الإعدادات المحلية.") : desc}
    >
      <fieldset disabled={shared} style={{ border: 0, margin: 0, padding: 0, opacity: shared ? 0.5 : 1 }}>
        <Toggle
          label={title}
          on={settings?.[settingKey] !== false}
          onChange={(v) => patch((s) => { if (v) delete s[settingKey]; else s[settingKey] = false; })}
        />
      </fieldset>
    </Row>
  );
}
