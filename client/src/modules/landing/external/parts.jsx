import { useEffect, useRef, useState } from "react";
import { Check, ChevronRight, Copy } from "lucide-react";
import { useToast } from "../../../components";
import "./external.css";

export function CopyButton({ text, label = "Copy", done = "Copied", iconOnly = false, className = "", ...props }) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const timer = useRef();
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy() {
    try {
      await navigator.clipboard.writeText(typeof text === "function" ? await text() : text);
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1800);
    } catch {
      toast("Copy failed. Select the text and copy it.");
    }
  }
  const Icon = copied ? Check : Copy;
  return (
    <button type="button" className={iconOnly ? `icon-button ${className}` : className} aria-label={iconOnly ? (copied ? done : label) : undefined} title={iconOnly ? label : undefined} onClick={copy} {...props}>
      <Icon size={14} aria-hidden="true" />
      {!iconOnly && <span aria-live="polite">{copied ? done : label}</span>}
    </button>
  );
}

export function RadioCards({ legend, name, value, options, onChange, disabled }) {
  return (
    <fieldset className="xl-choices">
      <legend>{legend}</legend>
      {Object.entries(options).map(([key, o]) => (
        <label key={key} className="xl-choice">
          <input type="radio" name={name} value={key} checked={value === key} disabled={disabled || o.disabled} onChange={() => onChange(key)} />
          <span>{o.label}</span>
          <small>{o.hint}</small>
        </label>
      ))}
    </fieldset>
  );
}

export function Disclosure({ title, summary, children }) {
  return (
    <details className="xl-disclosure">
      <summary><ChevronRight size={16} aria-hidden="true" />{title}{summary && <small>{summary}</small>}</summary>
      <div className="xl-body">{children}</div>
    </details>
  );
}

export function Code({ title, text, copyLabel = "Copy", children }) {
  return (
    <div className="xl-code">
      <div className="xl-code-head">
        <strong>{title}</strong>
        <div className="xl-toolbar">{children}<CopyButton text={text} label={copyLabel} /></div>
      </div>
      <pre tabIndex={0} aria-label={title}>{text}</pre>
    </div>
  );
}

export const Problems = ({ list }) =>
  list.length ? (
    <div className="error" role="alert">
      <div>{list.length === 1 ? list[0] : <ul style={{ margin: 0, paddingInlineStart: 18 }}>{list.map((p) => <li key={p}>{p}</li>)}</ul>}</div>
    </div>
  ) : null;

export function download(name, blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
