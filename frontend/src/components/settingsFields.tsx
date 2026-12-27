import React, { useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useT } from "../lib/i18n";
import { Chips, Segmented, Toggle } from "./ui";

/**
 * Whole-number input that commits on blur or Enter, never per keystroke:
 * auto-apply saves 1s after an edit, so a half-typed number would reach disk.
 * Out-of-range text shows an error and is not committed. Escape restores.
 */
export function CommitNumber({
  value, onCommit, onEdit, min, max, step, placeholder, label, width = 150,
}: {
  value: number | string | undefined;
  onCommit: (n: number | undefined) => void;
  onEdit?: () => void;   // the text changed, so an earlier commit is out of date
  min: number;
  max?: number;
  step?: number;
  placeholder?: string;
  label: string;
  width?: number;
}) {
  const t = useT();
  const errId = useId();
  const ref = useRef<HTMLInputElement>(null);
  const stored = value === undefined ? "" : String(value);
  const [text, setText] = useState(stored);
  const valid = (s: string) => {
    const n = Number(s);
    return s === "" || (Number.isInteger(n) && n >= min && (max === undefined || n <= max));
  };
  const [bad, setBad] = useState(() => !valid(stored));
  const reset = () => { setText(stored); setBad(!valid(stored)); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(reset, [stored]);

  const commit = () => {
    const s = text.trim();
    // a number input reports unparsable text as "", which must not read as "clear"
    if (ref.current?.validity.badInput || !valid(s)) { setBad(true); return; }
    setBad(false);
    if (s !== stored) onCommit(s === "" ? undefined : Number(s));
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4, alignItems: "flex-end" }}>
      <input
        ref={ref}
        type="number" min={min} max={max} step={step} className="input-sm" style={{ width }}
        aria-label={label} aria-invalid={bad} aria-describedby={bad ? errId : undefined}
        value={text} placeholder={placeholder}
        onChange={(e) => { setText(e.target.value); setBad(false); onEdit?.(); }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          if (e.key === "Escape") { reset(); onEdit?.(); }
          // flushed so the window-level Ctrl+S handler saves this value too
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") flushSync(commit);
        }}
      />
      {bad && (
        <span id={errId} role="alert" style={{ color: "var(--deny)", fontSize: 11.5, maxWidth: 220, textAlign: "end" }}>
          {max === undefined
            ? t(`Must be a whole number, ${min} or more.`, `يجب أن يكون عددًا صحيحًا لا يقل عن ${min}.`)
            : t(`Must be a whole number from ${min} to ${max}.`, `يجب أن يكون عددًا صحيحًا من ${min} إلى ${max}.`)}
        </span>
      )}
    </div>
  );
}

/**
 * Boolean setting. In user scope the default is stored by deleting the key. A
 * project file needs a third state, because an explicit default there overrides
 * the user's value while an absent key inherits it.
 */
export function ScopedToggle({
  value, def, isProject, label, onChange,
}: {
  value: boolean | undefined;
  def: boolean;
  isProject: boolean;
  label: string;
  onChange: (v: boolean | undefined) => void;
}) {
  const t = useT();
  if (!isProject) {
    return <Toggle label={label} on={value ?? def} onChange={(v) => onChange(v === def ? undefined : v)} />;
  }
  return (
    <Segmented
      label={label}
      value={value === undefined ? "" : value ? "on" : "off"}
      options={[
        { value: "", label: t("(inherit)", "(موروث)") },
        { value: "on", label: t("On", "تشغيل") },
        { value: "off", label: t("Off", "إيقاف") },
      ]}
      onChange={(v) => onChange(v === "" ? undefined : v === "on")}
    />
  );
}

/** Editable list of strings; reports undefined when it becomes empty. */
export function StringList({
  title, desc, values, onChange,
}: {
  title: string;
  desc?: React.ReactNode;
  values: string[] | undefined;
  onChange: (next: string[] | undefined) => void;
}) {
  const list = Array.isArray(values) ? values : [];
  return (
    <div className="row" style={{ display: "block" }} role="group" aria-label={title}>
      <div className="label" style={{ marginBlockEnd: 6 }}>
        <div className="t">{title}</div>
        {desc && <div className="d">{desc}</div>}
      </div>
      <Chips
        values={list}
        onAdd={(v) => { if (!list.includes(v)) onChange([...list, v]); }}
        onRemove={(v) => {
          const next = list.filter((x) => x !== v);
          onChange(next.length ? next : undefined);
        }}
      />
    </div>
  );
}
