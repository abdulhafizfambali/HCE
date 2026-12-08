import React, { useEffect, useRef, useState } from 'react';
import {
  Compartment,
  EditorState,
  Prec,
  StateEffect,
  StateField,
} from '@codemirror/state';
import {
  Decoration,
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers as cmLineNumbers,
  ViewPlugin,
  WidgetType,
} from '@codemirror/view';
import type { DecorationSet, ViewUpdate } from '@codemirror/view';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from '@codemirror/commands';
import {
  bracketMatching,
  foldGutter,
  indentOnInput,
  indentUnit,
} from '@codemirror/language';
import { highlightSelectionMatches, openSearchPanel, searchKeymap } from '@codemirror/search';
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  snippetCompletion,
} from '@codemirror/autocomplete';
import type { Completion, CompletionContext } from '@codemirror/autocomplete';
import type { EditorSettings, LanguageId } from '../types/ide';
import { getCodeMirrorThemeExtensions, getLanguageExtension } from '../utils/codemirrorSupport';
import {
  formatCssColorReplacement,
  hexToRgba,
  parseCssColorMatches,
  type CssColorFormat,
  type CssColorMatch,
} from '../utils/cssColorPicker';
import { hceFetch } from '../utils/apiClient';

interface CodeMirrorEditorProps {
  filePath: string;
  content: string;
  language: LanguageId;
  settings: EditorSettings;
  jumpTarget?: { path: string; line: number; column: number; nonce: number } | null;
  searchTriggerNonce?: number;
  pythonIntelliSense?: boolean;
  workspaceSummary?: string;
  onChange: (nextValue: string) => void;
  onCursorChange: (line: number, column: number) => void;
  onSave: () => void;
}

interface InlineGhostState {
  pos: number;
  text: string;
}

const setInlineGhostEffect = StateEffect.define<InlineGhostState>();
const clearInlineGhostEffect = StateEffect.define<null>();

class InlineGhostWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }

  eq(other: InlineGhostWidget): boolean {
    return other.text === this.text;
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'hce-inline-ghost-text';
    span.setAttribute('aria-hidden', 'true');
    span.setAttribute('data-testid', 'inline-ai-ghost-text');
    span.style.opacity = '0.46';
    span.style.pointerEvents = 'none';
    span.style.userSelect = 'none';
    span.style.whiteSpace = 'pre';
    span.style.color = 'var(--hce-text-muted)';
    span.textContent = this.text;
    return span;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

const COLOR_ENABLED_LANGUAGES = new Set<LanguageId>([
  'css',
  'html',
  'tsx',
  'jsx',
  'typescript',
  'javascript',
  'php',
  'xml',
  'json',
]);

class ColorSwatchWidget extends WidgetType {
  constructor(
    readonly match: CssColorMatch,
    readonly onOpen: (match: CssColorMatch, rect: DOMRect) => void
  ) {
    super();
  }

  eq(other: ColorSwatchWidget): boolean {
    return (
      other.match.cssColor === this.match.cssColor &&
      other.match.from === this.match.from &&
      other.match.raw === this.match.raw
    );
  }

  toDOM(): HTMLElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'hce-color-swatch';
    btn.setAttribute('data-testid', 'css-color-swatch');
    btn.setAttribute('aria-label', `Pick color ${this.match.raw}`);
    btn.setAttribute('title', `Pick color (${this.match.raw})`);
    btn.style.display = 'inline-block';
    btn.style.width = '11px';
    btn.style.height = '11px';
    btn.style.verticalAlign = 'middle';
    btn.style.marginRight = '4px';
    btn.style.marginTop = '-2px';
    btn.style.padding = '0';
    btn.style.borderRadius = '2px';
    btn.style.border = '1px solid rgba(255, 255, 255, 0.55)';
    btn.style.boxShadow = 'inset 0 0 0 1px rgba(0, 0, 0, 0.28)';
    btn.style.cursor = 'pointer';
    btn.style.backgroundColor = this.match.cssColor;
    btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onOpen(this.match, btn.getBoundingClientRect());
    });
    return btn;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function buildCssColorDecorations(
  view: EditorView,
  onOpenRef: React.MutableRefObject<(match: CssColorMatch, rect: DOMRect) => void>
): DecorationSet {
  const ranges: ReturnType<Decoration['range']>[] = [];
  for (const { from, to } of view.visibleRanges) {
    const slice = view.state.doc.sliceString(from, to);
    const matches = parseCssColorMatches(slice);
    for (const m of matches) {
      const absFrom = from + m.from;
      const absTo = from + m.to;
      ranges.push(
        Decoration.widget({
          widget: new ColorSwatchWidget(
            { ...m, from: absFrom, to: absTo },
            (match, rect) => onOpenRef.current(match, rect)
          ),
          side: -1,
        }).range(absFrom)
      );
    }
  }
  return Decoration.set(ranges, true);
}

function createCssColorPlugin(
  onOpenRef: React.MutableRefObject<(match: CssColorMatch, rect: DOMRect) => void>
) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = buildCssColorDecorations(view, onOpenRef);
      }
      update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged) {
          this.decorations = buildCssColorDecorations(update.view, onOpenRef);
        }
      }
    },
    {
      decorations: (v) => v.decorations,
    }
  );
}

const inlineGhostField = StateField.define<InlineGhostState | null>({
  create() {
    return null;
  },
  update(value, tr) {
    for (const eff of tr.effects) {
      if (eff.is(setInlineGhostEffect)) {
        return eff.value;
      }
      if (eff.is(clearInlineGhostEffect)) {
        return null;
      }
    }
    if (tr.docChanged || tr.selection) {
      return null;
    }
    return value;
  },
  provide: (field) =>
    EditorView.decorations.from(field, (ghost): DecorationSet => {
      if (!ghost || !ghost.text) return Decoration.none;
      return Decoration.set([
        Decoration.widget({
          widget: new InlineGhostWidget(ghost.text),
          side: 1,
        }).range(ghost.pos),
      ]);
    }),
});

const PYTHON_COMPLETIONS: Completion[] = [
  snippetCompletion('def ${name}(${params}) -> ${None}:\n    ${pass}', {
    label: 'def',
    detail: 'Python function definition',
    type: 'keyword',
  }),
  snippetCompletion('async def ${name}(${params}) -> ${None}:\n    ${pass}', {
    label: 'async def',
    detail: 'Async coroutine function',
    type: 'keyword',
  }),
  snippetCompletion('class ${ClassName}:\n    def __init__(self, ${args}) -> None:\n        ${pass}', {
    label: 'class',
    detail: 'Python class with __init__',
    type: 'keyword',
  }),
  snippetCompletion('if __name__ == "__main__":\n    ${main()}', {
    label: 'ifmain',
    detail: 'Entry-point guard',
    type: 'keyword',
  }),
  snippetCompletion('with open("${path}", "${r}", encoding="utf-8") as ${f}:\n    ${data = f.read()}', {
    label: 'with open',
    detail: 'Context-managed file I/O',
    type: 'function',
  }),
  snippetCompletion('try:\n    ${pass}\nexcept ${Exception} as ${err}:\n    print(f"Error: {${err}}")', {
    label: 'try',
    detail: 'try/except block',
    type: 'keyword',
  }),
  snippetCompletion('for ${item} in ${iterable}:\n    ${pass}', {
    label: 'for',
    detail: 'for-in loop',
    type: 'keyword',
  }),
  snippetCompletion('print(f"${message}")', {
    label: 'print',
    detail: 'Built-in print()',
    type: 'function',
  }),
  { label: 'isinstance', type: 'function', detail: 'Type check built-in' },
  { label: 'enumerate', type: 'function', detail: 'Index-value iterator' },
  { label: 'dataclass', type: 'keyword', detail: 'from dataclasses import dataclass' },
  { label: 'Path', type: 'class', detail: 'from pathlib import Path' },
  { label: 'asyncio', type: 'namespace', detail: 'Async I/O stdlib module' },
  { label: 'json', type: 'namespace', detail: 'JSON stdlib module' },
];

function pythonCompletionSource(context: CompletionContext) {
  const word = context.matchBefore(/[\w.]*/);
  if (!word || (word.from === word.to && !context.explicit)) return null;
  return {
    from: word.from,
    options: PYTHON_COMPLETIONS,
  };
}

function getCompletionExtension(language: LanguageId, pythonIntelliSense: boolean) {
  if (language === 'python' && pythonIntelliSense) {
    return autocompletion({ override: [pythonCompletionSource] });
  }
  return autocompletion();
}

export const CodeMirrorEditor: React.FC<CodeMirrorEditorProps> = ({
  filePath,
  content,
  language,
  settings,
  jumpTarget,
  searchTriggerNonce = 0,
  pythonIntelliSense = false,
  workspaceSummary = '',
  onChange,
  onCursorChange,
  onSave,
}) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const minimapCanvasRef = useRef<HTMLCanvasElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);

  const [inlineStatus, setInlineStatus] = useState<'idle' | 'loading' | 'ready'>('idle');
  const [activeColorPicker, setActiveColorPicker] = useState<{
    from: number;
    to: number;
    raw: string;
    hex6: string;
    alpha: number;
    format: CssColorFormat;
    uppercaseHex: boolean;
    x: number;
    y: number;
  } | null>(null);

  const languageComp = useRef(new Compartment());
  const themeComp = useRef(new Compartment());
  const wrapComp = useRef(new Compartment());
  const lineNumComp = useRef(new Compartment());
  const tabComp = useRef(new Compartment());
  const closeBracketsComp = useRef(new Compartment());
  const completionComp = useRef(new Compartment());
  const colorComp = useRef(new Compartment());

  const onChangeRef = useRef(onChange);
  const onCursorRef = useRef(onCursorChange);
  const onSaveRef = useRef(onSave);
  const filePathRef = useRef(filePath);
  const languageRef = useRef(language);
  const inlineEnabledRef = useRef(settings.inlineAiCompletion);
  const workspaceSummaryRef = useRef(workspaceSummary);
  const openColorPickerRef = useRef<(match: CssColorMatch, rect: DOMRect) => void>(() => {});

  const isExternalSyncRef = useRef(false);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  onChangeRef.current = onChange;
  onCursorRef.current = onCursorChange;
  onSaveRef.current = onSave;
  filePathRef.current = filePath;
  languageRef.current = language;
  inlineEnabledRef.current = settings.inlineAiCompletion;
  workspaceSummaryRef.current = workspaceSummary;
  openColorPickerRef.current = (match, rect) => {
    const popWidth = 248;
    const popHeight = 250;
    const x = Math.max(8, Math.min(window.innerWidth - popWidth - 12, rect.left));
    const y =
      rect.bottom + popHeight + 12 <= window.innerHeight
        ? rect.bottom + 6
        : Math.max(8, rect.top - popHeight - 6);
    setActiveColorPicker({
      from: match.from,
      to: match.to,
      raw: match.raw,
      hex6: match.hex6,
      alpha: match.alpha,
      format: match.format,
      uppercaseHex: match.uppercaseHex,
      x,
      y,
    });
  };

  const cancelPendingInlineFetch = () => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
  };

  const requestInlineCompletion = async (view: EditorView) => {
    if (!inlineEnabledRef.current) return;
    const sel = view.state.selection.main;
    if (!sel.empty) return;
    const pos = sel.head;
    const docText = view.state.doc.toString();
    const prefix = docText.slice(0, pos);
    const suffix = docText.slice(pos);

    if (prefix.trim().length < 2) return;

    cancelPendingInlineFetch();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    setInlineStatus('loading');

    try {
      const res = await hceFetch('/api/agent/inline-completion', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          filePath: filePathRef.current,
          language: languageRef.current,
          prefix,
          suffix,
          workspaceSummary: workspaceSummaryRef.current,
        }),
      });
      if (!res.ok) {
        setInlineStatus('idle');
        return;
      }
      const data = (await res.json()) as { completion?: string };
      const suggestion = typeof data.completion === 'string' ? data.completion : '';
      if (!suggestion || controller.signal.aborted) {
        setInlineStatus('idle');
        return;
      }

      const activeView = viewRef.current;
      if (!activeView) return;
      const currentSel = activeView.state.selection.main;
      if (
        !currentSel.empty ||
        currentSel.head !== pos ||
        activeView.state.doc.toString() !== docText
      ) {
        setInlineStatus('idle');
        return;
      }

      activeView.dispatch({
        effects: setInlineGhostEffect.of({ pos, text: suggestion }),
      });
      setInlineStatus('ready');
    } catch {
      if (!controller.signal.aborted) {
        setInlineStatus('idle');
      }
    }
  };

  const scheduleInlineCompletion = (view: EditorView) => {
    cancelPendingInlineFetch();
    if (!inlineEnabledRef.current) {
      setInlineStatus('idle');
      return;
    }
    const sel = view.state.selection.main;
    if (!sel.empty) {
      setInlineStatus('idle');
      return;
    }
    const line = view.state.doc.lineAt(sel.head);
    const textBeforeCursorOnLine = line.text.slice(0, sel.head - line.from);
    if (!textBeforeCursorOnLine.trim()) {
      setInlineStatus('idle');
      return;
    }

    debounceTimerRef.current = setTimeout(() => {
      void requestInlineCompletion(view);
    }, 650);
  };

  const drawMinimap = (text: string, view: EditorView | null) => {
    const canvas = minimapCanvasRef.current;
    if (!canvas || !settings.minimap) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.height > 0 && canvas.height !== Math.floor(rect.height)) {
      canvas.height = Math.floor(rect.height);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const width = canvas.width;
    const height = canvas.height;
    ctx.clearRect(0, 0, width, height);

    const isDark =
      settings.theme === 'obsidian' ||
      settings.theme === 'tokyo-night' ||
      settings.theme === 'dracula' ||
      settings.theme === 'github-dark' ||
      settings.theme === 'one-dark-pro';
    ctx.fillStyle = isDark ? 'rgba(230, 237, 243, 0.24)' : 'rgba(15, 23, 42, 0.22)';

    const lines = text.split('\n');
    const total = lines.length;
    const maxRows = Math.min(total, Math.floor(height / 2));
    const step = total / Math.max(1, maxRows);

    for (let row = 0; row < maxRows; row++) {
      const lineIdx = Math.floor(row * step);
      const line = lines[lineIdx] ?? '';
      if (!line.trim()) continue;
      const indent = Math.min(20, line.search(/\S|$/));
      const len = Math.min(width - 6, Math.max(4, Math.floor(line.trim().length * 0.65)));
      ctx.fillRect(3 + Math.floor(indent * 0.6), row * 2, len, 1);
    }

    if (view && total > 0) {
      const scroller = view.scrollDOM;
      const scrollRatio = scroller.scrollTop / Math.max(1, scroller.scrollHeight);
      const visibleRatio = Math.min(1, scroller.clientHeight / Math.max(1, scroller.scrollHeight));
      const bandTop = Math.floor(scrollRatio * height);
      const bandHeight = Math.max(18, Math.floor(visibleRatio * height));
      ctx.fillStyle = isDark ? 'rgba(59, 130, 246, 0.14)' : 'rgba(37, 99, 235, 0.12)';
      ctx.fillRect(0, bandTop, width, bandHeight);
      ctx.strokeStyle = isDark ? 'rgba(96, 165, 250, 0.28)' : 'rgba(37, 99, 235, 0.28)';
      ctx.strokeRect(0.5, bandTop + 0.5, width - 1, Math.max(16, bandHeight - 1));
    }
  };

  // Mount CodeMirror once
  useEffect(() => {
    if (!hostRef.current) return;

    const startState = EditorState.create({
      doc: content,
      extensions: [
        history(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        highlightSelectionMatches(),
        foldGutter(),
        EditorState.allowMultipleSelections.of(true),
        inlineGhostField,
        languageComp.current.of(getLanguageExtension(language)),
        themeComp.current.of(getCodeMirrorThemeExtensions(settings.theme, settings.fontSize)),
        wrapComp.current.of(settings.wordWrap ? EditorView.lineWrapping : []),
        lineNumComp.current.of(settings.lineNumbers ? cmLineNumbers() : []),
        tabComp.current.of(indentUnit.of(' '.repeat(settings.tabSize))),
        closeBracketsComp.current.of(settings.autoCloseBrackets ? closeBrackets() : []),
        completionComp.current.of(getCompletionExtension(language, pythonIntelliSense)),
        colorComp.current.of(
          COLOR_ENABLED_LANGUAGES.has(language)
            ? createCssColorPlugin(openColorPickerRef)
            : []
        ),
        Prec.high(
          keymap.of([
            {
              key: 'Tab',
              run: (view) => {
                const ghost = view.state.field(inlineGhostField, false);
                if (!ghost || !ghost.text) return false;
                const head = view.state.selection.main.head;
                if (head !== ghost.pos) return false;
                view.dispatch({
                  changes: { from: head, to: head, insert: ghost.text },
                  selection: { anchor: head + ghost.text.length },
                  effects: clearInlineGhostEffect.of(null),
                });
                setInlineStatus('idle');
                return true;
              },
            },
            {
              key: 'Ctrl-ArrowRight',
              run: (view) => {
                const ghost = view.state.field(inlineGhostField, false);
                if (!ghost || !ghost.text) return false;
                const head = view.state.selection.main.head;
                if (head !== ghost.pos) return false;
                const wordMatch = ghost.text.match(/^\s*\S+/);
                const chunk = wordMatch ? wordMatch[0] : ghost.text;
                const remainder = ghost.text.slice(chunk.length);
                view.dispatch({
                  changes: { from: head, to: head, insert: chunk },
                  selection: { anchor: head + chunk.length },
                  effects: remainder
                    ? setInlineGhostEffect.of({ pos: head + chunk.length, text: remainder })
                    : clearInlineGhostEffect.of(null),
                });
                setInlineStatus(remainder ? 'ready' : 'idle');
                return true;
              },
            },
            {
              key: 'Alt-ArrowRight',
              run: (view) => {
                const ghost = view.state.field(inlineGhostField, false);
                if (!ghost || !ghost.text) return false;
                const head = view.state.selection.main.head;
                if (head !== ghost.pos) return false;
                const wordMatch = ghost.text.match(/^\s*\S+/);
                const chunk = wordMatch ? wordMatch[0] : ghost.text;
                const remainder = ghost.text.slice(chunk.length);
                view.dispatch({
                  changes: { from: head, to: head, insert: chunk },
                  selection: { anchor: head + chunk.length },
                  effects: remainder
                    ? setInlineGhostEffect.of({ pos: head + chunk.length, text: remainder })
                    : clearInlineGhostEffect.of(null),
                });
                setInlineStatus(remainder ? 'ready' : 'idle');
                return true;
              },
            },
            {
              key: 'Escape',
              run: (view) => {
                const ghost = view.state.field(inlineGhostField, false);
                if (!ghost) return false;
                cancelPendingInlineFetch();
                view.dispatch({ effects: clearInlineGhostEffect.of(null) });
                setInlineStatus('idle');
                return true;
              },
            },
            {
              key: 'Alt-\\',
              run: (view) => {
                void requestInlineCompletion(view);
                return true;
              },
            },
          ])
        ),
        keymap.of([
          {
            key: 'Mod-s',
            run: () => {
              onSaveRef.current();
              return true;
            },
          },
          {
            key: 'Mod-f',
            run: (view) => {
              openSearchPanel(view);
              return true;
            },
          },
          {
            key: 'Mod-h',
            preventDefault: true,
            run: (view) => {
              openSearchPanel(view);
              requestAnimationFrame(() => {
                const searchInput =
                  view.dom.querySelector<HTMLInputElement>('.cm-search input[main-field="true"]') ??
                  view.dom.querySelector<HTMLInputElement>('.cm-search input');
                searchInput?.focus();
              });
              return true;
            },
          },
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...searchKeymap,
          ...historyKeymap,
          indentWithTab,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !isExternalSyncRef.current) {
            const val = update.state.doc.toString();
            onChangeRef.current(val);
            drawMinimap(val, update.view);
            setInlineStatus('idle');
            scheduleInlineCompletion(update.view);
          } else if (update.selectionSet && !update.docChanged) {
            const hasGhost = Boolean(update.state.field(inlineGhostField, false));
            if (!hasGhost) {
              setInlineStatus((prev) => (prev === 'ready' ? 'idle' : prev));
            }
          }
          if (update.selectionSet || update.docChanged) {
            const head = update.state.selection.main.head;
            const line = update.state.doc.lineAt(head);
            onCursorRef.current(line.number, head - line.from + 1);
          }
        }),
      ],
    });

    const view = new EditorView({
      state: startState,
      parent: hostRef.current,
    });

    viewRef.current = view;

    const handleScroll = () => {
      drawMinimap(view.state.doc.toString(), view);
    };
    view.scrollDOM.addEventListener('scroll', handleScroll, { passive: true });
    drawMinimap(content, view);

    return () => {
      cancelPendingInlineFetch();
      view.scrollDOM.removeEventListener('scroll', handleScroll);
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Reconfigure compartments without tearing down editor
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (!settings.inlineAiCompletion) {
      cancelPendingInlineFetch();
      if (view.state.field(inlineGhostField, false)) {
        view.dispatch({ effects: clearInlineGhostEffect.of(null) });
      }
      setInlineStatus('idle');
    }
    view.dispatch({
      effects: [
        languageComp.current.reconfigure(getLanguageExtension(language)),
        themeComp.current.reconfigure(getCodeMirrorThemeExtensions(settings.theme, settings.fontSize)),
        wrapComp.current.reconfigure(settings.wordWrap ? EditorView.lineWrapping : []),
        lineNumComp.current.reconfigure(settings.lineNumbers ? cmLineNumbers() : []),
        tabComp.current.reconfigure(indentUnit.of(' '.repeat(settings.tabSize))),
        closeBracketsComp.current.reconfigure(settings.autoCloseBrackets ? closeBrackets() : []),
        completionComp.current.reconfigure(getCompletionExtension(language, pythonIntelliSense)),
        colorComp.current.reconfigure(
          COLOR_ENABLED_LANGUAGES.has(language)
            ? createCssColorPlugin(openColorPickerRef)
            : []
        ),
      ],
    });
    drawMinimap(view.state.doc.toString(), view);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    language,
    pythonIntelliSense,
    settings.theme,
    settings.fontSize,
    settings.wordWrap,
    settings.lineNumbers,
    settings.tabSize,
    settings.autoCloseBrackets,
    settings.minimap,
    settings.inlineAiCompletion,
  ]);

  // Open CodeMirror Find & Replace panel when triggered externally (Ctrl+H / menu)
  useEffect(() => {
    if (searchTriggerNonce <= 0) return;
    const view = viewRef.current;
    if (!view) return;
    openSearchPanel(view);
    requestAnimationFrame(() => {
      const searchInput =
        view.dom.querySelector<HTMLInputElement>('.cm-search input[main-field="true"]') ??
        view.dom.querySelector<HTMLInputElement>('.cm-search input');
      searchInput?.focus();
    });
  }, [searchTriggerNonce]);

  // Sync external document updates (file switches, formatting, AI agent applied edits)
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const currentDoc = view.state.doc.toString();
    if (currentDoc !== content) {
      cancelPendingInlineFetch();
      setInlineStatus('idle');
      isExternalSyncRef.current = true;
      view.dispatch({
        changes: { from: 0, to: currentDoc.length, insert: content },
        effects: clearInlineGhostEffect.of(null),
      });
      isExternalSyncRef.current = false;
      drawMinimap(content, view);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath, content]);

  useEffect(() => {
    setActiveColorPicker(null);
  }, [filePath]);

  useEffect(() => {
    if (!activeColorPicker) return;
    const onMouseDown = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setActiveColorPicker(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setActiveColorPicker(null);
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [activeColorPicker]);

  const applyColorPickerUpdate = (
    nextHex6: string,
    nextAlpha: number,
    nextFormat: CssColorFormat
  ) => {
    const view = viewRef.current;
    if (!view || !activeColorPicker) return;
    const nextText = formatCssColorReplacement(
      nextFormat,
      nextHex6,
      nextAlpha,
      activeColorPicker.uppercaseHex
    );
    const currentSlice = view.state.doc.sliceString(
      activeColorPicker.from,
      activeColorPicker.to
    );
    if (currentSlice !== activeColorPicker.raw) {
      setActiveColorPicker(null);
      return;
    }
    view.dispatch({
      changes: {
        from: activeColorPicker.from,
        to: activeColorPicker.to,
        insert: nextText,
      },
    });
    setActiveColorPicker((prev) =>
      prev
        ? {
            ...prev,
            raw: nextText,
            to: prev.from + nextText.length,
            hex6: nextHex6,
            alpha: nextAlpha,
            format: nextFormat,
          }
        : null
    );
  };

  // Jump to line/column when user clicks Search match or Diagnostic
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !jumpTarget || jumpTarget.path !== filePath) return;
    const clampedLine = Math.max(1, Math.min(jumpTarget.line, view.state.doc.lines));
    const lineObj = view.state.doc.line(clampedLine);
    const pos = Math.min(lineObj.to, lineObj.from + Math.max(0, jumpTarget.column - 1));
    view.dispatch({
      selection: { anchor: pos },
      effects: EditorView.scrollIntoView(pos, { y: 'center' }),
    });
    view.focus();
  }, [jumpTarget, filePath]);

  const handleMinimapClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const view = viewRef.current;
    const canvas = minimapCanvasRef.current;
    if (!view || !canvas) return;
    const rect = canvas.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
    const targetScrollTop = ratio * Math.max(0, view.scrollDOM.scrollHeight - view.scrollDOM.clientHeight);
    view.scrollDOM.scrollTop = targetScrollTop;
  };

  return (
    <div className="relative flex-1 min-h-0 flex overflow-hidden" data-testid="code-editor-surface">
      <div ref={hostRef} className="flex-1 min-w-0 h-full overflow-hidden" />

      {inlineStatus !== 'idle' && (
        <div
          data-testid="inline-ai-hint"
          className="absolute bottom-2 right-20 z-20 px-2 py-0.5 rounded border text-[10px] font-mono-code pointer-events-none select-none shadow-sm"
          style={{
            backgroundColor: 'var(--hce-surface)',
            borderColor: 'var(--hce-border)',
            color: inlineStatus === 'ready' ? 'var(--hce-accent)' : 'var(--hce-text-muted)',
          }}
        >
          {inlineStatus === 'loading'
            ? 'AI suggesting...'
            : 'Tab accept · Ctrl+→ word · Esc dismiss'}
        </div>
      )}

      {settings.minimap && (
        <div
          className="w-16 shrink-0 border-l hidden md:block cursor-pointer select-none"
          style={{
            backgroundColor: 'var(--hce-bg)',
            borderColor: 'var(--hce-border)',
          }}
        >
          <canvas
            ref={minimapCanvasRef}
            width={64}
            height={680}
            onClick={handleMinimapClick}
            aria-label="Code minimap overview"
            className="w-full h-full block"
          />
        </div>
      )}

      {activeColorPicker && (
        <div
          ref={pickerRef}
          data-testid="css-color-picker-popover"
          role="dialog"
          aria-label="CSS Color Picker"
          className="fixed z-50 w-[248px] rounded-md border shadow-2xl p-3 space-y-2.5 text-xs"
          style={{
            left: `${activeColorPicker.x}px`,
            top: `${activeColorPicker.y}px`,
            backgroundColor: 'var(--hce-surface)',
            borderColor: 'var(--hce-border)',
            color: 'var(--hce-text)',
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className="w-4 h-4 rounded border shrink-0"
                style={{
                  backgroundColor: formatCssColorReplacement(
                    'rgba',
                    activeColorPicker.hex6,
                    activeColorPicker.alpha
                  ),
                  borderColor: 'var(--hce-border)',
                }}
              />
              <span className="font-mono-code text-[11px] truncate">
                {activeColorPicker.raw}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setActiveColorPicker(null)}
              className="px-1.5 py-0.5 rounded text-[11px] hover:bg-[var(--hce-surface-hover)]"
              style={{ color: 'var(--hce-text-muted)' }}
            >
              Done
            </button>
          </div>

          <div className="flex items-center gap-2">
            <input
              type="color"
              aria-label="Pick CSS color"
              value={activeColorPicker.hex6}
              onChange={(e) =>
                applyColorPickerUpdate(
                  e.target.value,
                  activeColorPicker.alpha,
                  activeColorPicker.format
                )
              }
              className="w-10 h-8 rounded border cursor-pointer bg-transparent p-0"
              style={{ borderColor: 'var(--hce-border)' }}
            />
            <input
              type="text"
              aria-label="Hex color value"
              value={activeColorPicker.hex6}
              onChange={(e) => {
                const val = e.target.value.trim();
                const parsed = hexToRgba(val);
                if (parsed && /^#[0-9a-fA-F]{6}$/.test(val)) {
                  applyColorPickerUpdate(
                    val.toLowerCase(),
                    activeColorPicker.alpha,
                    activeColorPicker.format
                  );
                } else {
                  setActiveColorPicker((prev) => (prev ? { ...prev, hex6: val } : null));
                }
              }}
              className="flex-1 min-w-0 px-2 py-1 rounded border font-mono-code text-xs outline-none"
              style={{
                backgroundColor: 'var(--hce-bg)',
                borderColor: 'var(--hce-border)',
                color: 'var(--hce-text)',
              }}
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--hce-text-muted)' }}>
              <span>Opacity</span>
              <span className="font-mono-code">{Math.round(activeColorPicker.alpha * 100)}%</span>
            </div>
            <input
              type="range"
              aria-label="Color opacity"
              min={0}
              max={100}
              value={Math.round(activeColorPicker.alpha * 100)}
              onChange={(e) => {
                const nextAlpha = Number(e.target.value) / 100;
                const nextFmt: CssColorFormat =
                  nextAlpha < 1 && activeColorPicker.format === 'rgb'
                    ? 'rgba'
                    : nextAlpha < 1 && activeColorPicker.format === 'hsl'
                      ? 'hsla'
                      : activeColorPicker.format;
                applyColorPickerUpdate(activeColorPicker.hex6, nextAlpha, nextFmt);
              }}
              className="w-full accent-blue-500 cursor-pointer"
            />
          </div>

          <div className="flex items-center gap-1">
            {(
              [
                ['hex', 'HEX'],
                ['rgba', 'RGBA'],
                ['hsla', 'HSLA'],
              ] as const
            ).map(([fmt, label]) => {
              const active =
                activeColorPicker.format === fmt ||
                (fmt === 'rgba' && activeColorPicker.format === 'rgb') ||
                (fmt === 'hsla' && activeColorPicker.format === 'hsl');
              return (
                <button
                  key={fmt}
                  type="button"
                  onClick={() =>
                    applyColorPickerUpdate(
                      activeColorPicker.hex6,
                      activeColorPicker.alpha,
                      fmt
                    )
                  }
                  className="flex-1 py-1 rounded border text-[10px] font-semibold transition-colors"
                  style={{
                    borderColor: active ? 'var(--hce-accent)' : 'var(--hce-border)',
                    backgroundColor: active ? 'var(--hce-accent-soft)' : 'var(--hce-bg)',
                    color: active ? 'var(--hce-text)' : 'var(--hce-text-muted)',
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center justify-between gap-1 pt-0.5">
            {['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#a855f7', '#ffd700', '#7f8ea3', '#ffffff'].map(
              (preset) => (
                <button
                  key={preset}
                  type="button"
                  aria-label={`Select preset color ${preset}`}
                  onClick={() =>
                    applyColorPickerUpdate(
                      preset,
                      activeColorPicker.alpha,
                      activeColorPicker.format
                    )
                  }
                  className="w-5 h-5 rounded border hover:scale-110 transition-transform"
                  style={{
                    backgroundColor: preset,
                    borderColor: 'var(--hce-border)',
                  }}
                />
              )
            )}
          </div>
        </div>
      )}
    </div>
  );
};
