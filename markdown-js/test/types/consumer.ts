import { Plain, type VimEditor } from "@dbalmain/vici-editor";
import { LanguageService } from "@dbalmain/vici-lang";
import { MarkdownEditor } from "@dbalmain/vici-markdown";

const languages = new LanguageService("/data/");
const host = document.createElement("div");

const editor: VimEditor = new MarkdownEditor(host, {
  languages,
  text: "# Notes\n",
  format: (text) => languages.formatText(text, "markdown", 80),
});
editor.focus();

// @ts-expect-error `languages` is required
new MarkdownEditor(host, { text: "" });
// @ts-expect-error it always takes vi input
new MarkdownEditor(host, { languages, input: new Plain() });
const plain = { languages, input: new Plain() };
// @ts-expect-error nor from a variable
new MarkdownEditor(host, plain);
// @ts-expect-error nor from a spread
new MarkdownEditor(host, { ...plain, text: "" });
