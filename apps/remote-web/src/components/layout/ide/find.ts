//! Keeps inline find and replace on CodeMirror's search state, commands and undo history.
import {
  SearchQuery,
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  openSearchPanel,
  replaceAll,
  replaceNext,
  search,
  selectMatches,
  setSearchQuery,
} from "@codemirror/search";
import { keymap, runScopeHandlers, type EditorView, type Panel } from "@codemirror/view";

function button(label: string, caption: string, run: () => void) {
  const control = document.createElement("button");
  control.type = "button";
  control.title = label;
  control.setAttribute("aria-label", label);
  control.textContent = caption;
  control.onclick = run;
  return control;
}

function input(label: string, commit: () => void) {
  const field = document.createElement("input");
  field.setAttribute("aria-label", label);
  field.placeholder = label;
  field.autocomplete = "off";
  field.spellcheck = false;
  field.oninput = commit;
  return field;
}

export function editorSearch(zh: boolean) {
  let expand: (() => void) | undefined;
  function createPanel(view: EditorView): Panel {
    const dom = document.createElement("div");
    dom.className = "cm-search ide-find";
    const row = dom.appendChild(document.createElement("div"));
    const second = dom.appendChild(document.createElement("div"));
    second.hidden = true;
    const query = input(zh ? "查找" : "Find", commit);
    query.setAttribute("main-field", "true");
    const replacement = input(zh ? "替换" : "Replace", commit);
    const counter = document.createElement("output");
    const editable = !view.state.readOnly;
    const disclosure = button(zh ? "显示替换" : "Show replace", "", () => toggle(second.hidden));
    disclosure.setAttribute("aria-expanded", "false");
    function toggle(open: boolean) {
      second.hidden = !open;
      disclosure.setAttribute("aria-expanded", String(open));
      disclosure.title = open ? (zh ? "隐藏替换" : "Hide replace") : zh ? "显示替换" : "Show replace";
      disclosure.setAttribute("aria-label", disclosure.title);
      query.focus();
    }
    if (editable) {
      row.append(disclosure);
      expand = () => toggle(true);
    }
    function option(label: string, text: string) {
      const control = button(label, text, () => {
        control.setAttribute("aria-pressed", String(control.getAttribute("aria-pressed") !== "true"));
        commit();
        query.focus();
      });
      return control;
    }
    const matchCase = option(zh ? "区分大小写" : "Match case", "Aa");
    const whole = option(zh ? "全字匹配" : "Whole words", "W");
    const regex = option(zh ? "正则表达式" : "Regex", ".*");
    const previous = button(zh ? "上一个" : "Previous", "↑", () => findPrevious(view));
    const next = button(zh ? "下一个" : "Next", "↓", () => findNext(view));
    const select = button(zh ? "选择全部匹配项" : "Select all matches", zh ? "全部" : "All", () =>
      selectMatches(view),
    );
    // Replacing the last match disables the button. Move focus before that can strand Esc on the page.
    function replace(every: boolean) {
      replacement.focus();
      if (every) replaceAll(view);
      else replaceNext(view);
    }
    const one = button(replacement.placeholder, replacement.placeholder, () => replace(false));
    const all = button(zh ? "全部替换" : "Replace all", zh ? "全部替换" : "Replace all", () => replace(true));
    row.append(
      query,
      counter,
      matchCase,
      whole,
      regex,
      previous,
      next,
      select,
      button(zh ? "关闭" : "Close", "×", () => closeSearchPanel(view)),
    );
    if (editable) second.append(replacement, one, all);

    function commit() {
      view.dispatch({
        effects: setSearchQuery.of(
          new SearchQuery({
            search: query.value,
            replace: replacement.value,
            caseSensitive: matchCase.getAttribute("aria-pressed") === "true",
            wholeWord: whole.getAttribute("aria-pressed") === "true",
            regexp: regex.getAttribute("aria-pressed") === "true",
          }),
        ),
      });
    }

    function sync() {
      const spec = getSearchQuery(view.state);
      if (query.value !== spec.search) query.value = spec.search;
      if (replacement.value !== spec.replace) replacement.value = spec.replace;
      matchCase.setAttribute("aria-pressed", String(spec.caseSensitive));
      whole.setAttribute("aria-pressed", String(spec.wholeWord));
      regex.setAttribute("aria-pressed", String(spec.regexp));
      query.setAttribute("aria-invalid", String(!!spec.search && !spec.valid));
      let total = 0;
      let current = 0;
      if (spec.valid) {
        const cursor = spec.getCursor(view.state);
        const selection = view.state.selection.main;
        for (let hit = cursor.next(); !hit.done && total < 1000; hit = cursor.next()) {
          total++;
          if (hit.value.from === selection.from && hit.value.to === selection.to) current = total;
        }
      }
      counter.textContent = !spec.search
        ? ""
        : !spec.valid
          ? "!"
          : total >= 1000
            ? "999+"
            : current + "/" + total;
      for (const control of [previous, next, select, one, all]) control.disabled = !total;
    }
    dom.onkeydown = (e) => {
      if (e.isComposing) return;
      if (e.key === "Escape") {
        e.preventDefault();
        closeSearchPanel(view);
        return;
      }
      if (runScopeHandlers(view, e, "search-panel")) e.preventDefault();
      else if (e.key === "Enter" && (e.target === query || e.target === replacement)) {
        e.preventDefault();
        if (e.target === replacement) replaceNext(view);
        else (e.shiftKey ? findPrevious : findNext)(view);
      }
    };
    return {
      dom,
      top: true,
      mount() {
        sync();
        query.focus();
        query.select();
      },
      update(update) {
        if (
          update.docChanged ||
          update.selectionSet ||
          getSearchQuery(update.state) !== getSearchQuery(update.startState)
        )
          sync();
      },
      destroy() {
        expand = undefined;
      },
    };
  }
  return [
    search({ top: true, createPanel }),
    keymap.of([
      {
        key: "Mod-r",
        scope: "editor search-panel",
        run: (view) => {
          openSearchPanel(view);
          expand?.();
          return true;
        },
      },
    ]),
  ];
}
