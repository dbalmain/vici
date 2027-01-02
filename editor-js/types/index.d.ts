// The public API of @dbalmain/vici-editor, written by hand (D53).
//
// This file is the contract: anything not declared here is internal, whatever
// JavaScript happens to expose at runtime. `test/types.test.js` fails if the
// runtime exports of `src/index.js` and the value exports declared here are
// not the same set, or if a declared class member is missing at runtime, and
// `test/types/consumer.ts` type-checks a consumer that uses every name.
//
// Offsets named `start`, `end`, `offset` or `cursor` are UTF-8 byte offsets
// into the buffer, as vici counts them. LSP `Position`s are UTF-16, as LSP
// counts them; the conversion helpers below translate.

// -- the editor --------------------------------------------------------

/** The interpreter status, as `VimEditor#mode` names it. */
export type Mode = "normal" | "insert" | "replace" | "visual" | "visual-line" | "plain";

/** A highlight span: `scope` paints as `.hl-<scope>` (dots become dashes, cumulatively). */
export interface Span {
  start: number;
  end: number;
  scope: string;
}

/** A diagnostic range. `severity` is LSP's: 1 error, 2 warning, 3 info, 4 hint. */
export interface Diagnostic {
  start: number;
  end: number;
  severity?: number;
  message?: string;
}

/**
 * One buffer edit, as vici reports it. Rows and columns are 0-based; columns
 * are bytes. Read-only all the way down: it is vici's own frozen record, the
 * same object every hook and result sees, so copy it to adjust coordinates.
 */
export interface Edit {
  readonly startByte: number;
  readonly oldEndByte: number;
  readonly newEndByte: number;
  readonly startPoint: { readonly row: number; readonly col: number };
  readonly oldEndPoint: { readonly row: number; readonly col: number };
  readonly newEndPoint: { readonly row: number; readonly col: number };
}

/**
 * One edit for `VimEditor#applyEdits`: replace the bytes `[from, to)` of the
 * current buffer with `text`.
 */
export interface ByteEdit {
  from: number;
  to: number;
  text: string;
}

/**
 * What a formatter returns: the formatted text, or the edits that format it.
 * `message` is a note for the status line.
 */
export type FormatResult = string | { text: string; message?: string } | { edits: readonly ByteEdit[]; message?: string };

export type Formatter = (text: string) => FormatResult | Promise<FormatResult>;

export interface EditContext {
  /** Where the logical edit came from. A mixed batch reports `host`. */
  readonly origin: "typed" | "completion" | "host";
  /** The currently open undo group, if any. The identity is local to this editor. */
  readonly undoGroupId: number | null;
}

export interface VimEditorOptions {
  /** Initial buffer text. */
  text?: string;
  /** Supply a fresh Plain interpreter for non-modal editing. Defaults to vi. */
  input?: Plain;
  /** What a screen reader calls the view, such as `"Query"`. */
  label?: string;
  /** Shown in the status line, and the default LSP `languageId`. */
  language?: string | null;
  /** Indent width for `>>`, `<<` and autoindent. Default 4. */
  indent?: number;
  /** Line-comment marker (`#`, `//`; no whitespace inside it): what `gc` writes, and what `<CR>`, `o` and `O` continue. Null for none. */
  lineComment?: string | null;
  /** Whether a new line after a comment starts with the marker too. Default true. */
  continueComments?: boolean;
  /**
   * What a line opened by `<CR>`, `o` or `O` starts with, in place of the
   * indentation and comment marker of the line before; null for those. `text`
   * has the new line, which starts at the byte `offset`; after `<CR>` it may
   * already hold what was to the caret's right. `above` is true for `O`. It is
   * typed, so `.` repeats it and `u` takes it with the line. vi input only.
   */
  newLine?: (line: { readonly text: string; readonly offset: number; readonly above: boolean }) => string | null;
  /**
   * The indentation of a line whose first character, at the byte `offset` of
   * `text`, has just been typed; null to leave it as it is. A `}` or a `|` can
   * go to its own column so. It is typed, as what `newLine` returns is. vi
   * input only.
   */
  reindent?: (line: { readonly text: string; readonly offset: number }) => string | null;
  /**
   * What `:w` and `<leader>F` run over the whole buffer. If the buffer or the
   * mode changes while it is awaited, the result is not applied. It goes
   * back through `applyEdits`: one undo step, the caret on its character.
   * `attachLsp` fills it in when the server formats and the host has none.
   */
  format?: Formatter;
  /** Called after a successful `:w`, with the formatted text. */
  onWrite?: (text: string) => void;
  /**
   * Called with the text after each logical edit, but not after `setText`, which
   * the host itself called. A hook's `onEdit` hears of that too.
   */
  onChange?: (text: string) => void;
  /** Initial highlight spans. */
  spans?: Span[];
  /** Initial diagnostics. */
  diagnostics?: Diagnostic[];
  /** Supplies highlight spans after each change; a stale answer is dropped. */
  highlight?: (text: string) => Span[] | null | Promise<Span[] | null>;
  /** The leader key. Default `\`. */
  leader?: string;
  /** A yank (`yy`, visual `y`) also goes to the system clipboard; a delete doesn't. Default true. */
  yankToClipboard?: boolean;
  /** Recover from a keyboard extension (Vimium) that blurs the editor on Escape. Default false. */
  extensionEscapeFallback?: boolean;
}

/** One of the host's own keys, for `VimEditor#bind`. */
export interface KeyBinding {
  /** What it does, as a short phrase, for the list `g?` shows. */
  does: string;
  /** The heading to list it under. A host's headings come first. */
  group: string;
  /** Default `["normal"]`. Visual mode doesn't inherit a binding of normal's. */
  modes?: readonly ("normal" | "visual")[];
  /**
   * Called once the key is dealt with: its edit is reported and drawn, so this
   * may edit, move the focus or replace the text; call `render()` if it edits.
   * A macro runs all its keys first. `count` is the number typed before the keys, or null.
   */
  run(editor: VimEditor, context: { readonly count: number | null }): void;
}

/** Keys and what they do. `keys` is in vici's spelling (`"g?"`, `"<C-CR>"`). */
export interface KeyRow {
  keys: string;
  does: string;
  group: string;
}

/**
 * An extension hook. Register with `VimEditor#addHook`; every member is optional.
 */
export interface VimEditorHook {
  /** Sees each vi key, in vici's spelling, before dispatch. Return `true` to consume it. */
  onKey?(key: string, editor: VimEditor): boolean | void;
  /**
   * After each logical edit. `edits` is `null` when `setText` replaced the
   * whole buffer, so hosts know to resync rather than patch. `text` is what the
   * edit left. That isn't yet `editor.text()` when a hook before this one made
   * another edit, which every hook is told of next.
   */
  onEdit?(text: string, edits: readonly Edit[] | null, editor: VimEditor, context: EditContext): void;
  /** After each redraw. */
  onRender?(editor: VimEditor): void;
  /** Once per actual change of `mode`, whatever caused it (a key, a popup's `<Esc>`, `setText`). */
  onModeChange?(mode: Mode, previous: Mode, editor: VimEditor): void;
  /**
   * A click on a diagnostic, with all the bytes that its underline covers: the
   * most severe one's where several meet, and an empty range for the mark on an
   * empty line. A click that ends a drag isn't one.
   */
  onDiagnosticClick?(range: { readonly start: number; readonly end: number }, editor: VimEditor): void;
}

/** vici's non-modal interpreter, for `VimEditorOptions#input`. */
export { Plain } from "@dbalmain/vici";
import type { Editor, Plain } from "@dbalmain/vici";

export class VimEditor {
  /** Builds the editor inside `host`, replacing its contents. */
  constructor(host: HTMLElement, options?: VimEditorOptions);
  /** The element passed to the constructor. */
  readonly host: HTMLElement;
  /** The focusable editing surface. Read it (for focus checks); do not change its contents. */
  readonly view: HTMLElement;
  /** The language shown in the status line. */
  readonly language: string | null;
  /** The cursor's byte offset. */
  readonly cursor: number;
  /** The vi mode or `"plain"`. */
  readonly mode: Mode;
  /**
   * The status line's message. Set it to show one; the next key clears it,
   * and `render()` draws it.
   */
  message: string;
  /**
   * True while an IME composition is open in the view. `render()` defers
   * drawing until it ends, because replacing the view's DOM mid-composition
   * cancels it.
   */
  readonly composing: boolean;
  /** The buffer's text. */
  text(): string;
  /** Replace the whole buffer and redraw. With vi input, return to normal mode. */
  setText(text: string): void;
  /**
   * Make `text` the whole buffer as one undo step and redraw. Only the lines
   * that differ change, so the mode, marks and the caret's character stay.
   */
  replaceText(text: string): void;
  /**
   * Select the bytes from `start` to `end` and redraw: in vi's visual mode with
   * the caret on the last character, or with Plain's caret at `end`. Put `end`
   * first for a caret at the other end. A range that holds no character only
   * moves the caret: an empty one, or in vi just the end of a line. An
   * insert session ends and keys half typed are dropped. Does not take focus.
   */
  select(start: number, end: number): void;
  /**
   * What made the text: one object for each undo step now applied, oldest
   * first, after one for the text the editor opened with. Undo takes the last
   * away and redo brings the same object back, so a `WeakMap` can hold what a
   * host knows about each step. An open insert session that has typed
   * something is the last step.
   */
  undoPath(): readonly object[];
  /**
   * Move the cursor to a byte offset and redraw. Clamped to the buffer and to
   * a character boundary, and recorded in the jump list (`<C-o>` returns).
   * Does not take focus.
   */
  jumpTo(offset: number): void;
  /**
   * Apply edits whose offsets are all in the current buffer's coordinates,
   * through vici's `applyEdits`. Each edit is trimmed to the bytes it
   * changes; a batch that changes nothing leaves no undo step. Vi tries to
   * keep the caret on its character by splitting the edit that covers it.
   * Plain maps both endpoints through the supplied edits. With either input,
   * `cursorAfter` places the caret after `edits[cursorAfter]`. The batch is one
   * undo step of its own unless vi's `joinInsert` folds it into the open
   * insert session. Hooks see it as one edit; the caller redraws.
   *
   * Edits must not overlap, and may share a start only if all but the last
   * there are insertions. Anything else throws vici's `EditError` (`name`
   * `"EditError"`, with a `kind`) and changes nothing.
   *
   * Returns the edits that changed something, last first.
   */
  applyEdits(edits: readonly ByteEdit[], options?: { cursorAfter?: number; joinInsert?: boolean }): Edit[];
  /** In vi mode, feed one key in vici's spelling (`"i"`, `"<Esc>"`, `"<C-n>"`), as if typed. */
  handle(key: string): void;
  /** Take the keyboard, and scroll the page to the caret. */
  focus(): void;
  /** Release focus deliberately, without triggering the Escape fallback. */
  blur(): void;
  /**
   * Redraw from the buffer. Deferred while `composing`. The view scrolls to the
   * caret; the page does too, but only while the editor has focus.
   */
  render(): void;
  /**
   * Run a function of the host's when `keys`, in vici's spelling, are typed. It
   * replaces whatever had those keys. Returns a function that takes it off
   * again. `.` never repeats it. Throws for keys that are empty or don't parse, a
   * mode other than those two, a missing `does`, `group` or `run`, and with
   * Plain input.
   */
  bind(keys: string, binding: KeyBinding): () => void;
  /**
   * What can follow the keys half typed, each `keys` being the part still to
   * type. Empty when nothing is, while an operator waits, and with Plain input.
   */
  keysAfter(): KeyRow[];
  /**
   * Whether `<Esc>` typed here would do something, so that a page should leave
   * it alone: outside vi's normal mode, with a count, a command, a search or a
   * `:` line half typed, or while a completion list or an IME composition is
   * open.
   */
  readonly needsEscape: boolean;
  /** Whether the text has the keyboard. */
  readonly focused: boolean;
  /** What `:w` and `<leader>F` run, or null: the `format` option until it is set. */
  format: Formatter | null;
  /** Whether the list of keys is open, and so has the keyboard. */
  readonly showsKeys: boolean;
  /**
   * Open the list of the mode's keys, as `g?` does, or draw it again. `extra`
   * adds rows for keys the page answers outside the editor. With Plain input,
   * lists Plain's editing keys, completion popup keys when completions are
   * attached, and `extra`.
   */
  showKeys(extra?: readonly KeyRow[]): void;
  /** Register an extension hook. Returns an unsubscribe function. */
  addHook(hook: VimEditorHook): () => void;
  /**
   * Take the editor off the page, with whatever was attached to it: completion,
   * diagnostics, a language server's document, a page's keys. For a page that
   * makes another in its place. Don't use the editor after this. If something
   * throws as it is taken away, the rest still goes and the error is thrown last.
   */
  destroy(): void;
  /**
   * Run `end` once when the editor is destroyed, or now if it has been. What
   * was added last goes first, and no hook is called by then. Returns a
   * function that takes it off, for something that ends sooner.
   */
  onDestroy(end: () => void): () => void;
  /** Replace the highlight spans. */
  setSpans(spans: Span[]): void;
  getSpans(): readonly Span[];
  /**
   * Replace the diagnostics. A zero-width one is drawn on the character before
   * it, or the first one when the point is at the start of a non-empty line.
   * A point inside a multibyte character marks that character. An empty line
   * is a marker. Only the drawing is widened; the stored range is unchanged.
   */
  setDiagnostics(diagnostics: Diagnostic[]): void;
  getDiagnostics(): readonly Diagnostic[];

  // For a subclass that draws the text its own way, as `@dbalmain/vici-markdown`
  // does. It overrides `draw`, and `forgetView` if it keeps elements from one
  // draw to the next. `addHook` tells it about keys and edits.

  /** vici's own editor. Edit through this class, so that hooks and spans follow. */
  protected readonly editor: Editor;
  /** The element to draw the text in, inside `view`. */
  protected readonly code: HTMLElement;
  /** Draw everything, ending with `drawStatus`. `render` calls it, but not while `composing`. */
  protected draw(revealCaret?: boolean): void;
  /**
   * Append `text` to `into`, with the caret at the byte `cursorByte` of it.
   * Without one, no caret.
   */
  protected drawText(into: Node, text: string, cursorByte?: number | null, selected?: boolean): void;
  /** Make the caret, for text that `drawText` doesn't draw. A draw makes one. */
  protected caret(under: string): HTMLElement;
  /** Draw the status line, scroll to the caret and call the `onRender` hooks. */
  protected drawStatus(revealCaret?: boolean): void;
  /** The browser changed `code` itself: keep none of its elements for the next draw. */
  protected forgetView(): void;
  /** The rules at the cursor, for new lines, `>>`, `gc` and the status line. */
  protected syntax(): { language: string | null; indent: number; lineComment: string | null };
}

// -- completion and diagnostics UI -------------------------------------

/** LSP `Position`: 0-based line, UTF-16 character. */
export interface Position {
  line: number;
  character: number;
}

/** LSP `Range`. */
export interface Range {
  start: Position;
  end: Position;
}

/** LSP `TextEdit`. */
export interface TextEdit {
  range: Range;
  newText: string;
}

/** LSP `MarkupContent`: plain text or the small markdown subset the doc box renders. */
export interface MarkupContent {
  kind: "plaintext" | "markdown";
  value: string;
}

/** The fields of an LSP `CompletionItem` the popup reads. */
export interface CompletionItem {
  label: string;
  kind?: number;
  detail?: string;
  documentation?: string | MarkupContent;
  filterText?: string;
  insertText?: string;
  textEdit?: TextEdit;
  [field: string]: unknown;
}

export interface CompletionContext {
  text: string;
  cursor: number;
  position: Position;
  /** The word before the cursor, by `wordPattern`. */
  prefix: string;
  /** LSP `CompletionTriggerKind`: 1 invoked, 2 trigger character. */
  triggerKind: number;
  triggerCharacter: string | null;
}

export interface CompletionOptions {
  complete(
    context: CompletionContext,
  ): CompletionItem[] | { items: CompletionItem[] } | null | Promise<CompletionItem[] | { items: CompletionItem[] } | null>;
  /**
   * Characters that open the popup when typed, or when an accepted item ends
   * in one. A space counts if listed. Default `.` and `:`.
   */
  triggerCharacters?: string[];
  /** Default 80. */
  debounceMs?: number;
  /** Word-prefix length that opens the popup while typing. Default 1. */
  minPrefix?: number;
  /** What counts as the word before the cursor; must end in `$`. */
  wordPattern?: RegExp;
  /**
   * Filter items by prefix client-side. Default true. When false, an open list
   * stays visible but stale while the answer for newly typed text is awaited;
   * a stale item is never selected or accepted.
   */
  filter?: boolean;
}

export interface CompletionHandle {
  /** Whether the list is showing, stale or not. */
  readonly isOpen: boolean;
  readonly items: readonly CompletionItem[];
  /** -1 when nothing is selected. */
  readonly selectedIndex: number;
  readonly popupEl: HTMLElement;
  /** The documentation box shown beside the menu for the selected item. */
  readonly docEl: HTMLElement;
  /** Request completions now, selecting the first item. */
  open(options?: { triggerKind?: number; triggerCharacter?: string | null }): void;
  /** Close the list and cancel any request for one. */
  close(): void;
  /** Step the selection by `delta`, wrapping. Does nothing while the list is stale. */
  select(delta: number): void;
  /**
   * Accept the selected item, or the first when nothing is selected.
   * Returns whether anything was accepted: never a stale item.
   * `.` records a backspace only for a character this insert session typed
   * and still has; the rest of the replaced range is not recorded.
   */
  accept(): boolean;
  setTriggerCharacters(chars: string[]): void;
  destroy(): void;
}

/** An LSP `Diagnostic` (UTF-16 range) as a server publishes it. */
export interface LspDiagnostic {
  range: Range;
  severity?: number;
  message?: string;
  source?: string;
  code?: number | string;
  [field: string]: unknown;
}

export interface DiagnosticsHandle {
  readonly barEl: HTMLElement;
  /** Accepts LSP diagnostics (with `range`) or byte-offset ones. */
  setDiagnostics(list: LspDiagnostic[] | Diagnostic[]): void;
  clear(): void;
  destroy(): void;
}

/** A semantic token type to scope map, or a function deciding per token. */
export type ScopeMap =
  | Record<string, string>
  | ((tokenType: string, modifiers: string[], typeIndex: number, modBits: number) => string | null | undefined);

export interface AttachLspOptions {
  /** Default `file:///buffer`. */
  uri?: string;
  /** Default the editor's `language`, else `plaintext`. */
  languageId?: string;
  /** Paint semantic tokens when the server offers them in full. Default true. */
  semanticTokens?: boolean;
  scopeMap?: ScopeMap;
  /** Passed to `initialize` when the client is not yet initialized. */
  initializeParams?: Record<string, unknown>;
  debounceMs?: number;
  tokenDebounceMs?: number;
  minPrefix?: number;
  filter?: boolean;
  /** Default: the server's `completionProvider.triggerCharacters`. */
  triggerCharacters?: string[];
  wordPattern?: RegExp;
  /**
   * On leaving insert or Replace mode for normal mode, run the editor's
   * `format`, the server's unless the host gave its own, as one undo step. The
   * answer is dropped if the buffer or the mode changed while it was out, or a
   * `:w` asked again. Needs the server's `documentFormattingProvider`. Default
   * false.
   */
  formatOnInsertLeave?: boolean;
  /**
   * More `FormattingOptions` for the server, asked for with each request: where
   * the caret is, say, for a server that leaves a line being written alone.
   */
  formattingOptions?: () => Partial<FormattingOptions>;
}

/** LSP `CodeAction`, or a `Command`, which has no `edit`. */
export interface CodeAction {
  title: string;
  kind?: string;
  isPreferred?: boolean;
  disabled?: { reason: string };
  edit?: {
    changes?: Record<string, TextEdit[]>;
    /** Text edits; creating, renaming and deleting files is ignored. */
    documentChanges?: Array<
      | { textDocument: { uri: string; version: number | null }; edits: TextEdit[] }
      | { kind: "create" | "rename" | "delete"; [field: string]: unknown }
    >;
  };
  [field: string]: unknown;
}

export interface LspBinding {
  readonly completion: CompletionHandle;
  readonly diagnostics: DiagnosticsHandle;
  refreshTokens(): Promise<void>;
  /** Detach everything and send `didClose`. The editor's own `destroy()` does this too. */
  destroy(): void;
}

/** One of a page's keys, for `PageKeys`. */
export interface PageBinding extends Omit<KeyBinding, "group" | "run"> {
  /** Default: `PageKeysOptions#group`. */
  group?: string;
  /** `"page"` for a key that means nothing inside the editor. Default `"both"`. */
  where?: "both" | "page";
  /** Outside the editor, `editor` is the one last attached, if any, and `count` is null. */
  run(editor: VimEditor | null, context: { readonly count: number | null }): void;
}

/** A key that only one editor has, for `PageKeys#attach`. */
export type OwnBinding = Omit<KeyBinding, "group"> & Pick<PageBinding, "group">;

export interface PageKeysOptions {
  /** By their keys, in vici's spelling: `{ "gn": { does: "next page", run } }`. */
  keys: Readonly<Record<string, PageBinding>>;
  /** The heading to list them under. */
  group: string;
  /** Rows for keys that the page answers some other way, for `list()`. */
  rows?: readonly (Omit<KeyRow, "group"> & { group?: string })[];
  /** Whether the keys work outside the editor just now. Default always. */
  active?(): boolean;
  /** Runs before a key's `run`, when it was typed outside the editor. */
  before?(): void;
  /**
   * Called when what can follow the keys half typed changes, inside the editor
   * or outside: the rest of each of these keys that they may still become, and
   * nothing once they are typed or dropped. For labels on a page's buttons.
   */
  onNext?(next: readonly string[]): void;
}

/**
 * Keys that work across a page as well as in its editor. Inside it they are
 * vi's, bound with `VimEditor#bind`. Outside they are read from the window,
 * except in a text box, a picker or an open list of keys, and before the
 * page's own listeners. Escape, a click or leaving the window drops them half
 * typed. With Plain input they work only outside.
 */
export class PageKeys {
  constructor(options: PageKeysOptions);
  /**
   * Bind the keys in `editor` too, and `own`, which work only there. A page
   * that makes its editor again attaches each in turn.
   */
  attach(editor: VimEditor, own?: Readonly<Record<string, OwnBinding>>): void;
  /** Open the attached editor's list of keys, with this page's in it. */
  list(): void;
  /** Stop reading keys outside the editor, and take out what `attach` bound in it. */
  destroy(): void;
}

export function attachCompletion(editor: VimEditor, options: CompletionOptions): CompletionHandle;
export function attachDiagnostics(editor: VimEditor): DiagnosticsHandle;
/**
 * Wire the editor to a server. What the server can do decides what it gets:
 * completion, diagnostics, semantic tokens, `:w` when the host has no `format`,
 * and quick fixes. `gra`, or a click on an underline, applies the fix that the
 * server prefers there, else its first, as one undo step. Resolves to null,
 * with nothing attached, when the editor is destroyed by the time the server is
 * ready.
 */
export function attachLsp(editor: VimEditor, client: LspClient, options?: AttachLspOptions): Promise<LspBinding | null>;

// -- the LSP client ----------------------------------------------------

/** A Web Worker, `MessagePort`, or anything with the same four members. */
export interface PostMessageTransport {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  removeEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  start?(): void;
}

export interface PublishDiagnosticsParams {
  uri: string;
  version?: number;
  diagnostics: LspDiagnostic[];
}

export interface LspClientOptions {
  onDiagnostics?(params: PublishDiagnosticsParams): void;
  /** Every server notification, after any method-specific listeners. */
  onNotification?(method: string, params: unknown): void;
  /** Answers server-to-client requests; unanswered ones get -32601. */
  onRequest?(method: string, params: unknown): unknown;
}

/** LSP `FormattingOptions`. */
export interface FormattingOptions {
  tabSize: number;
  insertSpaces: boolean;
  trimTrailingWhitespace?: boolean;
  insertFinalNewline?: boolean;
  trimFinalNewlines?: boolean;
  [key: string]: boolean | number | string | undefined;
}

export interface SemanticTokensLegend {
  tokenTypes: string[];
  tokenModifiers: string[];
}

export class LspClient {
  constructor(transport: PostMessageTransport, options?: LspClientOptions);
  /** The server's capabilities, once `initialize` has resolved. */
  readonly capabilities: Record<string, any> | null;
  readonly serverInfo: { name: string; version?: string } | null;
  readonly semanticTokensLegend: SemanticTokensLegend | null;
  readonly initialized: boolean;
  /** Handshake once; repeat and concurrent calls share the first. */
  initialize(params?: Record<string, unknown>): Promise<unknown>;
  request<T = unknown>(method: string, params?: unknown): Promise<T>;
  notify(method: string, params?: unknown): void;
  onNotification(method: string, listener: (params: any) => void): () => void;
  onDiagnostics(listener: (params: PublishDiagnosticsParams) => void): () => void;
  /** The latest version sent for `uri`, or undefined if it is not open. */
  documentVersion(uri: string): number | undefined;
  /** `version` is 1, or the one after the last of a document closed under the same URI. */
  didOpen(uri: string, languageId: string, text: string, version?: number): number;
  didChange(uri: string, text: string, version?: number): number;
  didClose(uri: string): void;
  completion(
    uri: string,
    position: Position,
    context?: { triggerKind: number; triggerCharacter?: string },
  ): Promise<{ isIncomplete: boolean; items: CompletionItem[] }>;
  semanticTokensFull(uri: string): Promise<{ resultId?: string; data: number[] } | null>;
  /** `textDocument/formatting`: the server's edits over the text it last saw; `[]` for none. */
  formatting(uri: string, options: FormattingOptions): Promise<TextEdit[]>;
  /** `textDocument/codeAction`: what the server can do about `range`; `[]` for nothing. */
  codeActions(
    uri: string,
    range: Range,
    context: { diagnostics: readonly LspDiagnostic[]; only?: readonly string[] },
  ): Promise<CodeAction[]>;
  shutdown(): Promise<void>;
  dispose(): void;
}

export const DEFAULT_TOKEN_TYPES: readonly string[];
export const DEFAULT_TOKEN_MODIFIERS: readonly string[];
export const DEFAULT_SEMANTIC_SCOPES: Readonly<Record<string, string>>;

/** The index in the string `text` of a UTF-8 byte offset, clamped to it and to a character. */
export function byteOffsetToIndex(text: string, byteOffset: number): number;
/** The UTF-8 byte offset of an index in the string `text`, clamped to it and to a character. */
export function indexToByteOffset(text: string, index: number): number;
export function byteOffsetToPosition(text: string, byteOffset: number): Position;
export function positionToByteOffset(text: string, position: Position): number;
export function rangeToByteSpan(text: string, range: Range): { start: number; end: number };
/**
 * LSP edits against `text` as `applyEdits` edits, ordered by start and then
 * end, so an insertion sharing a start with a replacement goes first.
 */
export function textEditsToByteEdits(text: string, edits: readonly TextEdit[]): ByteEdit[];
export function decodeSemanticTokens(
  text: string,
  data: readonly number[],
  legend: SemanticTokensLegend | null | undefined,
  scopeMap?: ScopeMap,
): Span[];
export function diagnosticsToByteSpans(
  text: string,
  diagnostics: readonly LspDiagnostic[],
): Array<Diagnostic & { severity: number; message: string; source?: string; code?: number | string; range: Range }>;
/**
 * `text` cut where its highlight changes, each part with the classes the
 * editor paints it with, or `""` for none. For a page's own code blocks.
 */
export function highlightRuns(text: string, spans: readonly Span[]): Array<{ text: string; className: string }>;
