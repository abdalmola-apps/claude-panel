import { useT } from "../lib/i18n";
import { setAt } from "../lib/settingsPath";
import { useStore } from "../lib/store";
import { StringList } from "./settingsFields";
import { Card, Row, Toggle } from "./ui";

export function WorkingDirectoriesCard() {
  const { settings, patch, scope } = useStore();
  const t = useT();
  if (!settings) return null;
  const perms = settings.permissions ?? {};
  const set = (key: string, value: unknown) => patch((s) => setAt(s, ["permissions", key], value));
  const readTitle = t("Block reads outside", "حظر القراءة خارجها");
  const writeTitle = t("Block writes outside", "حظر الكتابة خارجها");

  return (
    <div style={{ marginBlockStart: 14 }}>
      <Card title={t("Working directories", "مجلدات العمل")} sub={t("where Claude’s file tools may go", "أين يُسمح لأدوات الملفات في Claude")}>
        <StringList
          title={t("Additional directories", "مجلدات إضافية")}
          desc={<>
            {t("Folders Claude can use besides the one it starts in.", "مجلدات يمكن لـ Claude استخدامها إضافةً إلى المجلد الذي يبدأ فيه.")}
            {scope && <> <b>{t("Folders added in a project file may not count for the blocks below. Add those in Global settings.", "قد لا تُحتسب المجلدات المضافة في ملف مشروع ضمن الحظر أدناه. أضفها في الإعدادات العامة.")}</b></>}
          </>}
          values={perms.additionalDirectories}
          onChange={(v) => set("additionalDirectories", v)}
        />
        <Row
          title={readTitle}
          desc={t("File tools refuse to read outside the working directories. Bash commands that can’t be traced will prompt even in bypass mode, unless sandboxed.", "ترفض أدوات الملفات القراءة خارج مجلدات العمل. وتستأذن أوامر Bash التي يتعذّر تتبّعها حتى في وضع التجاوز، ما لم تكن معزولة.")}
        >
          <Toggle
            label={readTitle} on={perms.blockReadsOutsideWorkingDirectories === true}
            onChange={(v) => set("blockReadsOutsideWorkingDirectories", v || undefined)}
          />
        </Row>
        <Row
          title={writeTitle}
          desc={t("File tools refuse to write outside them. Shell commands and MCP tools are not limited, and the EnterWorktree and ExitWorktree tools stop working.", "ترفض أدوات الملفات الكتابة خارجها. لا يشمل ذلك أوامر الصدفة وأدوات MCP، وتتوقف أداتا EnterWorktree وExitWorktree عن العمل.")}
        >
          <Toggle
            label={writeTitle} on={perms.blockWritesOutsideWorkingDirectories === true}
            onChange={(v) => set("blockWritesOutsideWorkingDirectories", v || undefined)}
          />
        </Row>
        <div style={{ color: "var(--muted)", fontSize: 11.5, paddingBlock: 8 }}>
          {t("Both blocks apply in every mode, including bypass. Off here does not lift a block set in another settings file. Restart running sessions after turning one off. To limit shell commands, use the Bash sandbox in Settings.", "يسري الحظران في كل الأوضاع، بما فيها التجاوز. الإيقاف هنا لا يرفع حظرًا مضبوطًا في ملف إعدادات آخر. أعد تشغيل الجلسات الجارية بعد إيقاف أحدهما. لتقييد أوامر الصدفة استخدم عزل Bash في الإعدادات.")}
        </div>
      </Card>
    </div>
  );
}
