// The public API of @dbalmain/vici-markdown, written by hand.

import { VimEditor, type VimEditorOptions } from "@dbalmain/vici-editor";
import type { LanguageService } from "@dbalmain/vici-lang";

export interface MarkdownEditorOptions extends Omit<VimEditorOptions, "input"> {
  /** It always takes vi input. */
  input?: never;
  /** What parses the text and highlights its fenced code. */
  languages: Pick<LanguageService, "parse" | "syntaxOf" | "guestSpans">;
}

/** A `VimEditor` that draws every block of its markdown but the caret's as rendered text. */
export class MarkdownEditor extends VimEditor {
  constructor(host: HTMLElement, options: MarkdownEditorOptions);
}
