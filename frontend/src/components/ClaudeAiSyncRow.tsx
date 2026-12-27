import { useStore } from "../lib/store";
import { useT } from "../lib/i18n";
import { Row, Toggle } from "./ui";

/** On/off for a claude.ai sync key. Unset means on, so On removes the key in user
 *  settings; local settings need an explicit true to undo a user-level false. */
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
      desc={shared ? t("Not available here: Claude Code ignores this key in a project’s shared settings.json. Pick the user or local settings.", "غير متاح هنا: يتجاهل Claude Code هذا المفتاح في ملف settings.json المشترك للمشروع. اختر إعدادات المستخدم أو الإعدادات المحلية.") : `${desc} ${scope
        ? t("This shows the selected file only: while the key is not set in it, the user settings apply.", "يعرض هذا الملف المحدّد فقط: ما دام المفتاح غير محدّد فيه، تسري إعدادات المستخدم.")
        : t("On removes the key, which is the default.", "التشغيل يزيل المفتاح، وهو الوضع الافتراضي.")}`}
    >
      <fieldset disabled={shared} style={{ border: 0, margin: 0, padding: 0, opacity: shared ? 0.5 : 1 }}>
        <Toggle
          label={title}
          on={settings?.[settingKey] !== false}
          onChange={(v) => patch((s) => { if (v && !scope) delete s[settingKey]; else s[settingKey] = v; })}
        />
      </fieldset>
    </Row>
  );
}
