import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../../api";
import {
  commercePatch, commerceProblems, generalPatch, generalProblems, readCommerce, readGeneral, readTracking, trackingPatch, trackingProblems,
} from "./model";

const SECTIONS = {
  general: { read: readGeneral, patch: generalPatch, problems: (d) => Object.values(generalProblems(d)) },
  commerce: { read: readCommerce, patch: commercePatch, problems: commerceProblems },
  tracking: { read: readTracking, patch: trackingPatch, problems: trackingProblems },
};
const KEYS = Object.keys(SECTIONS);
const readAll = (data) => Object.fromEntries(KEYS.map((k) => [k, SECTIONS[k].read(data)]));
const text = (all) => Object.fromEntries(KEYS.map((k) => [k, JSON.stringify(all[k])]));

// The edits of one page. Saves run one after the other with the version the
// server last returned, so typing during a save loses nothing. With `auto`
// (the wizard), valid changes are saved after a short pause and on leaving.
export function useDrafts(editor, { auto = false } = {}) {
  const id = editor.data.page._id;
  const [drafts, setDrafts] = useState(() => readAll(editor.data));
  const [base, setBase] = useState(() => text(readAll(editor.data)));
  const [state, setState] = useState("");
  const version = useRef(editor.data.page.external.version);
  const live = useRef({});
  const queue = useRef(Promise.resolve());
  const dirty = useMemo(() => KEYS.filter((k) => JSON.stringify(drafts[k]) !== base[k]), [drafts, base]);
  const problems = useMemo(() => Object.fromEntries(KEYS.map((k) => [k, SECTIONS[k].problems(drafts[k])])), [drafts]);
  useEffect(() => {
    live.current = { drafts, base, run: editor.run };
  });
  const change = useCallback((key, value) => setDrafts((d) => ({ ...d, [key]: value })), []);

  const save = useCallback(
    (keys = KEYS, extra = {}) => {
      const job = queue.current.then(async () => {
        const sent = live.current.drafts;
        const changed = keys.filter((k) => JSON.stringify(sent[k]) !== live.current.base[k] && !SECTIONS[k].problems(sent[k]).length);
        if (!changed.length && !Object.keys(extra).length) return true;
        setState("saving");
        const body = { version: version.current, ...Object.fromEntries(changed.map((k) => [k, SECTIONS[k].patch(sent[k])])), ...extra };
        const result = await live.current.run(async () => {
          const answer = await api(`/landing-pages/${id}/external`, { method: "PATCH", body });
          version.current = answer.page.external.version;
          return answer;
        });
        if (!result) {
          setState("error");
          return false;
        }
        const saved = Object.fromEntries(changed.map((k) => [k, JSON.stringify(sent[k])]));
        live.current.base = { ...live.current.base, ...saved };
        setBase((b) => ({ ...b, ...saved }));
        setState("saved");
        return result;
      });
      queue.current = job.catch(() => {});
      return job;
    },
    [id],
  );
  const reset = useCallback((data) => {
    const all = readAll(data);
    version.current = data.page.external.version;
    setDrafts(all);
    setBase(text(all));
  }, []);

  // The page was reloaded with a version saved elsewhere.
  const received = editor.data.page.external.version;
  useEffect(() => {
    if (received !== version.current) reset(editor.data);
  }, [received, editor.data, reset]);

  const pending = auto ? dirty.filter((k) => !problems[k].length).map((k) => JSON.stringify(drafts[k])).join() : "";
  useEffect(() => {
    if (!pending) return undefined;
    const timer = setTimeout(() => save(), 1200);
    return () => clearTimeout(timer);
  }, [pending, save]);
  useEffect(() => () => {
    if (auto) save();
  }, [auto, save]);

  return { drafts, change, save, reset, dirty, problems, state };
}
