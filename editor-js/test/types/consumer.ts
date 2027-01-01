// A consumer of the public API, type-checked by `test/types.test.js` with
// `tsc --noEmit`. It imports the package by name, so the `exports` map's
// `types` entry is exercised too. Never run.
//
// Every return value lands in a local with an explicit type, so a declared
// return type that changes shape fails here rather than being discarded.

import {
  PageKeys,
  Plain,
  VimEditor,
  attachCompletion,
  attachDiagnostics,
  attachLsp,
  LspClient,
  DEFAULT_TOKEN_TYPES,
  DEFAULT_TOKEN_MODIFIERS,
  DEFAULT_SEMANTIC_SCOPES,
  byteOffsetToIndex,
  indexToByteOffset,
  highlightRuns,
  byteOffsetToPosition,
  positionToByteOffset,
  rangeToByteSpan,
  textEditsToByteEdits,
  decodeSemanticTokens,
  diagnosticsToByteSpans,
  type ByteEdit,
  type CodeAction,
  type CompletionHandle,
  type Diagnostic,
  type DiagnosticsHandle,
  type Edit,
  type EditContext,
  type FormatResult,
  type KeyRow,
  type LspBinding,
  type LspDiagnostic,
  type Mode,
  type Position,
  type Span,
  type TextEdit,
  type VimEditorHook,
} from "@dbalmain/vici-editor";

/** Draws its text its own way. */
export class Receipt extends VimEditor {
  readonly #lines = new Map<string, HTMLElement>();
  protected override draw(revealCaret?: boolean): void {
    const at: number = this.editor.cursor;
    this.drawText(this.code, this.text(), at);
    const caret: HTMLElement = this.caret(" ");
    this.code.append(caret);
    this.drawStatus(revealCaret);
  }
  protected override forgetView(): void {
    this.#lines.clear();
  }
  protected override syntax(): { language: string | null; indent: number; lineComment: string | null } {
    return { ...super.syntax(), indent: 2 };
  }
}

export async function mountCheckout(host: HTMLElement, worker: Worker): Promise<() => void> {
  const editor = new VimEditor(host, {
    text: "| where cart.total > 100",
    language: "shopql",
    label: "Query",
    indent: 2,
    newLine: ({ text, offset, above }) => (above && text.length > offset ? "| " : null),
    reindent: ({ text, offset }) => (text.slice(offset).startsWith("|") ? "" : null),
    lineComment: "#",
    extensionEscapeFallback: true,
    onChange: (text: string) => void text.length,
    format: async (text: string): Promise<FormatResult> => ({ text: text.trim(), message: "1 clause reordered" }),
  });
  editor.message = "cart saved";
  const pageKeys: PageKeys = new PageKeys({
    group: "Shop",
    keys: {
      gn: { does: "next order", run: (at, { count }) => void (at?.text() ?? count) },
      ge: { does: "go to the query", where: "page", run: (at) => at?.focus() },
    },
    rows: [{ keys: "<C-CR>", does: "check out" }],
    active: () => !editor.composing,
    onNext: (rest: readonly string[]) => void rest.length,
  });
  pageKeys.attach(editor, { "g.": { does: "run", modes: ["visual"], run: () => undefined } });
  pageKeys.list();
  pageKeys.destroy();
  const stay: () => void = editor.onDestroy(() => pageKeys.destroy());
  stay();
  editor.replaceText("| where cart.total > 200");
  editor.select(0, 7);
  const steps: readonly object[] = editor.undoPath();
  const listing: boolean = editor.showsKeys;
  editor.format = async (text) => ({ edits: [{ from: 0, to: text.length, text: "" }] });
  void [steps, listing];
  const composing: boolean = editor.composing;
  void composing;

  const hook: VimEditorHook = {
    onModeChange(mode: Mode, previous: Mode) {
      if (previous === "insert" && mode === "normal") editor.setSpans([]);
    },
    onEdit(_text, edits, _editor, context) {
      if (edits !== null) void edits[0]?.startByte;
      // @ts-expect-error -- vici's edits are frozen records (Astra round 6, #6)
      if (edits !== null) edits[0].startPoint.row = 0;
      const info: EditContext = context;
      const group: number | null = info.undoGroupId;
      void [info.origin, group];
    },
  };
  editor.addHook({ onDiagnosticClick: ({ start, end }, clicked) => clicked.select(start, end) });
  const unhook: () => void = editor.addHook(hook);
  const remove: () => void = editor.bind("gra", {
    does: "apply the quick fix",
    group: "Code",
    modes: ["normal", "visual"],
    run: (given: VimEditor, { count }: { readonly count: number | null }) => void [given.cursor, count],
  });
  // @ts-expect-error -- insert mode has no bindings of the host's
  editor.bind("gra", { does: "fix", group: "Code", modes: ["insert"], run() {} });
  const next: KeyRow[] = editor.keysAfter();
  const escape: boolean = editor.needsEscape && editor.focused;
  editor.showKeys([...next, { keys: "<C-CR>", does: "run the query", group: "Page" }]);
  void [remove, escape];
  const offset: number = positionToByteOffset(editor.text(), { line: 0, character: 2 });
  editor.jumpTo(offset);
  const mode: Mode = editor.mode;
  const cursor: number = editor.cursor;
  const text: string = editor.text();
  const spans: readonly Span[] = editor.getSpans();
  const current: readonly Diagnostic[] = editor.getDiagnostics();
  void [mode, cursor, text, spans, current];

  const client = new LspClient(worker);
  const attached: LspBinding | null = await attachLsp(editor, client, {
    uri: "file:///checkout.shopql",
    filter: false,
    formatOnInsertLeave: true,
    formattingOptions: () => ({ caret: editor.cursor }),
  });
  const edits: TextEdit[] = await client.formatting("file:///checkout.shopql", { tabSize: 2, insertSpaces: true });
  for (const edit of edits) {
    const span: { start: number; end: number } = rangeToByteSpan(editor.text(), edit.range);
    void span;
  }
  const actions: CodeAction[] = await client.codeActions(
    "file:///checkout.shopql",
    { start: { line: 0, character: 0 }, end: { line: 0, character: 4 } },
    { diagnostics: [], only: ["quickfix"] },
  );
  void actions;
  const byteEdits: ByteEdit[] = textEditsToByteEdits(editor.text(), edits);
  const applied: Edit[] = editor.applyEdits(byteEdits, { joinInsert: false, cursorAfter: 0 });
  void applied;

  const completion: CompletionHandle = attachCompletion(editor, {
    complete: ({ prefix }) => [
      { label: `${prefix}login`, documentation: "plain doc" },
      { label: `${prefix}logout`, documentation: { kind: "markdown", value: "Signs out.\n\n```\nlogout\n```" } },
    ],
  });
  const docEl: HTMLElement = completion.docEl;
  void docEl;
  const diagnostics: DiagnosticsHandle = attachDiagnostics(editor);
  diagnostics.setDiagnostics([{ start: 0, end: 1, severity: 2, message: "slow query" }]);
  const position: Position = byteOffsetToPosition(editor.text(), editor.cursor);
  const decoded: Span[] = decodeSemanticTokens(editor.text(), [0, position.character, 1, 0, 0], null, DEFAULT_SEMANTIC_SCOPES);
  editor.setSpans(decoded);
  const index: number = byteOffsetToIndex(editor.text(), editor.cursor);
  const back: number = indexToByteOffset(editor.text(), index);
  const runs: Array<{ text: string; className: string }> = highlightRuns(editor.text(), decoded);
  void [back, runs];
  const published: LspDiagnostic[] = [{ range: { start: position, end: position }, message: "x" }];
  const converted: Array<{ start: number; end: number; severity: number; message: string }> = diagnosticsToByteSpans(
    editor.text(),
    published,
  );
  void converted;
  void [DEFAULT_TOKEN_TYPES.length, DEFAULT_TOKEN_MODIFIERS.length, editor.view === document.activeElement];

  return () => {
    unhook();
    completion.destroy();
    diagnostics.destroy();
    attached?.destroy();
    client.dispose();
  };
}

export function mountPlain(host: HTMLElement): Mode {
  return new VimEditor(host, { input: new Plain() }).mode;
}
