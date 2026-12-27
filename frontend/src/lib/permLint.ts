import type { PermList } from "./types";

export interface LintMessage { en: string; ar: string; }

// Fields a rule can't match by name: Claude Code ignores Tool(field:value) for these.
const PRIMARY_FIELD: Record<string, string> = {
  Bash: "command", PowerShell: "command",
  Read: "file_path", Edit: "file_path", Write: "file_path",
  Grep: "path", Glob: "path",
  NotebookEdit: "notebook_path", WebFetch: "url",
};
const USE_INSTEAD: Record<string, string> = {
  Bash: "Bash(rm *)", PowerShell: "PowerShell(Remove-Item *)", Read: "Read(./path)", Edit: "Edit(./path)",
  Write: "Edit(./path)", Grep: "Read(./path)", Glob: "Read(./path)",
  NotebookEdit: "Edit(./path)", WebFetch: "WebFetch(domain:host)",
};
// Isolates code inside Arabic text, so its brackets, slashes and * keep their places.
const ltr = (s: string) => `\u2066${s}\u2069`;
const BASH_PARAMS = ["run_in_background", "description", "timeout", "dangerouslyDisableSandbox"];

/**
 * Explain why Claude Code would skip a permission rule, or never match it.
 * Advisory only: null means nothing suspicious was found.
 */
export function lintRule(list: PermList, rule: string, isProject = false): LintMessage | null {
  const open = rule.indexOf("(");
  const tool = open < 0 ? rule : rule.slice(0, open);
  const spec = open < 0 ? null : rule.slice(open + 1).replace(/\)$/, "");
  const allow = list === "allow";

  if (allow && tool.includes("*") && !/^mcp__[^*]+__/.test(tool)) {
    return {
      en: "Skipped: an allow rule can use * in the tool name only after mcp__<server>__.",
      ar: `تُتخطّى: لا يمكن لقاعدة السماح استخدام * في اسم الأداة إلا بعد ${ltr("mcp__<server>__")}.`,
    };
  }
  if (spec === null || spec === "") return null;

  if (tool.startsWith("mcp__")) {
    if (allow) {
      return {
        en: "Matches nothing: an MCP allow rule can't have parentheses. Use the tool name alone.",
        ar: "لا تطابق شيئًا: لا تقبل قاعدة السماح لأدوات MCP الأقواس. استخدم اسم الأداة وحده.",
      };
    }
    if (tool.includes("*") || !/^mcp__.+?__.+/.test(tool)) {
      return {
        en: "Skipped: an MCP rule with parentheses must name one tool, as in mcp__server__tool(param:value).",
        ar: `تُتخطّى: يجب أن تسمّي قاعدة MCP ذات الأقواس أداةً واحدة، مثل ${ltr("mcp__server__tool(param:value)")}.`,
      };
    }
    return null;
  }

  const param = /^\s*([A-Za-z_]\w*)\s*:/.exec(spec)?.[1];
  const shell = tool === "Bash" || tool === "PowerShell";
  // Bash(command:*) is the valid prefix form for the shell builtin `command`.
  if (param && param === PRIMARY_FIELD[tool] && !(shell && spec === "command:*")) {
    return {
      en: `Ignored: ${param} can't be matched by name. Write it like ${USE_INSTEAD[tool]}.`,
      ar: `تُتجاهل: لا يمكن مطابقة ${param} بالاسم. اكتبها على نحو ${ltr(USE_INSTEAD[tool])}.`,
    };
  }

  const isParamRule = !allow && param !== undefined;
  if (spec !== "*" && !isParamRule) {
    if (tool === "Write" || tool === "NotebookEdit" || tool === "MultiEdit") {
      return {
        en: `Never matched: ${tool} rules with a path have no effect. Use Edit(${spec}).`,
        ar: `لا تُطابَق أبدًا: قواعد ${tool} التي تحوي مسارًا بلا أثر. استخدم ${ltr(`Edit(${spec})`)}.`,
      };
    }
    if (tool === "Glob" || tool === "Grep") {
      return {
        en: `Never matched: ${tool} rules with a path have no effect. Use Read(${spec}).`,
        ar: `لا تُطابَق أبدًا: قواعد ${tool} التي تحوي مسارًا بلا أثر. استخدم ${ltr(`Read(${spec})`)}.`,
      };
    }
  }

  if (tool === "Bash" && spec.replace(/:\*$/, "").includes(":*") && !(isParamRule && BASH_PARAMS.includes(param))) {
    return {
      en: "The :* form works only at the end. Here the colon is matched literally; use a space and *.",
      ar: `لا تعمل الصيغة ${ltr(":*")} إلا في النهاية. تُطابَق النقطتان هنا حرفيًا؛ استخدم مسافة ثم *.`,
    };
  }

  if ((tool === "Read" || tool === "Edit") && /^\/(home|Users|etc|root|var|tmp|opt|mnt|srv)(\/|$)/.test(spec)) {
    return {
      en: `Probably needs //: a single / is relative to ${isProject ? "the project" : "~/.claude"}. For an absolute path use ${tool}(/${spec}).`,
      ar: `تحتاج غالبًا إلى ${ltr("//")}: الشرطة المفردة / نسبية إلى ${isProject ? "المشروع" : "‎~/.claude"}. للمسار المطلق استخدم ${ltr(`${tool}(/${spec})`)}.`,
    };
  }
  return null;
}
