// Quick fixes: what a language server offers to do about a diagnostic.

import { whenTold } from "./editor.js";
import { displayDiagnostics } from "./host.js";
import { byteOffsetToPosition, diagnosticsToByteSpans, textEditsToByteEdits } from "./lsp-text.js";
import { applyAnswer, Requests } from "./requests.js";

const encoder = new TextEncoder();

/**
 * An action's edits to `uri`, whose version is `latest`. None if any is for
 * another version, or an action would be half done.
 */
function editsOf({ edit }, uri, latest) {
  if (!edit?.documentChanges) return edit?.changes?.[uri] ?? [];
  const changes = edit.documentChanges.filter((change) => change.textDocument?.uri === uri);
  const isOld = ({ textDocument: { version } }) => version != null && latest !== undefined && version !== latest;
  return changes.some(isOld) ? [] : changes.flatMap(({ edits }) => edits ?? []);
}

/**
 * The edits to `uri` of the action to take: the one the server prefers, or
 * else its first. None when no action has any; a command alone isn't run.
 */
function quickFixEdits(actions, uri, latest) {
  const usable = actions
    .filter(({ disabled }) => !disabled)
    .map((action) => ({ preferred: action.isPreferred, edits: editsOf(action, uri, latest) }))
    .filter(({ edits }) => edits.length > 0);
  return (usable.find(({ preferred }) => preferred) ?? usable[0])?.edits ?? [];
}

/** Which of the server's `diagnostics` are drawn over any of the bytes `start` to `end` of `text`. */
function drawnAt(text, diagnostics, start, end) {
  const bytes = encoder.encode(text);
  const past = Math.max(end, start + 1);
  return diagnostics.filter((diagnostic) => {
    const { ranges, marks } = displayDiagnostics(bytes, diagnosticsToByteSpans(text, [diagnostic]));
    return (
      ranges.some((range) => range.start < past && start < range.end) ||
      marks.some(({ at }) => start <= at && at < past)
    );
  });
}

/**
 * Offer the server's quick fixes: `gra`, as in Neovim, fixes what is under the
 * caret, and a click what it underlines. `diagnosticsOf(text)` is the server's
 * own list for that text. It lasts as long as `life`.
 */
export function attachQuickFixes(life, editor, client, uri, diagnosticsOf) {
  const requests = new Requests(editor);

  /** Apply the server's preferred fix for what is drawn over the bytes `start` to `end`. */
  const fix = async (start, end, { quiet = false } = {}) => {
    const request = requests.start();
    const { text } = request;
    const say = (message) => {
      editor.message = message;
      editor.render();
    };
    const found = drawnAt(text, diagnosticsOf(text), start, end);
    // A diagnostic can be drawn beside the point it is about, so ask at its own place.
    const range = found[0]?.range ?? { start: byteOffsetToPosition(text, start), end: byteOffsetToPosition(text, end) };
    let edits;
    try {
      const actions = await client.codeActions(uri, range, { diagnostics: found, only: ["quickfix"] });
      edits = textEditsToByteEdits(text, quickFixEdits(actions, uri, client.documentVersion?.(uri)));
    } catch (error) {
      if (request.current()) say(`not fixed: ${error?.message ?? error}`);
      return;
    }
    if (!request.current()) return;
    if (edits.length === 0) {
      if (!quiet) say("no fix here");
      return;
    }
    try {
      const wrong = applyAnswer(editor, edits);
      if (wrong !== null) editor.message = `not fixed: ${wrong}`;
    } finally {
      editor.render();
    }
  };

  life.add(() => requests.cancel());
  // A click may be meant for the text, so one that finds no fix says nothing.
  life.add(editor.addHook({ onDiagnosticClick: ({ start, end }) => fix(start, end, { quiet: true }) }));
  if (editor.mode === "plain") return;
  life.add(editor.bind("gra", {
    does: "apply the quick fix",
    group: "Code",
    // The server is asked once it has been told of every edit.
    run: () => whenTold(editor, () => {
      if (!life.over) void fix(editor.cursor, editor.cursor);
    }),
  }));
}
