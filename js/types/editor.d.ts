export { EditError } from "./surface.js";
/** An editing surface driven by an input interpreter, vi by default. */
export class Editor {
    /**
     * An editor driven by `input` instead of vi. The vi queries — `mode`,
     * `selection()` and the rest — are vi's alone and throw here unless `input`
     * is a `Vi`.
     *
     * Installing is a fresh start and one-way. The editor calls `input.attach`,
     * where the built-in interpreters drop everything they knew about another
     * document and keep only their configuration (vi's keymap, register,
     * macros and last find and search). An interpreter installed in one editor
     * cannot be installed in another: this throws a `TypeError`. If `attach`
     * throws, no editor is made and `input` may be installed again.
     * @param {string} text
     * @param {Input | Plain | Vi} input
     * @returns {Editor}
     */
    static withInput(text: string, input: Input | Plain | Vi): Editor;
    /** A Plain editor. @param {string} [text] */
    static plain(text?: string): Editor;
    /**
     * A vi editor.
     * @param {string} [text]
     * @param {import('./keymap.js').Keymap} [keymap]
     */
    constructor(text?: string, keymap?: import("./keymap.js").Keymap);
    /** The interpreter, fixed for the editor's life. @returns {Input | Plain | Vi} */
    get input(): Input | Plain | Vi;
    /** The surface paired with this editor's interpreter. */
    get surface(): Surface;
    /** The active half-open selection in a Plain editor, if any. */
    plainSelection(): [number, number] | null;
    /** The fixed end of a Plain selection, if any. */
    plainAnchor(): number | null;
    /** Run an operation on the attached Plain interpreter.
     * @param {import('./plain.js').PlainOp} action
     */
    performPlain(action: import("./plain.js").PlainOp): Effect[];
    /** Whether Plain claims a key in the editor's current state.
     * @param {import('./input-key.js').InputKey} input
     */
    claimsPlainKey(input: import("./input-key.js").InputKey): boolean;
    /** Close the Plain group if it is still the one the host armed.
     * @param {number} id
     */
    breakPlainIdleGroup(id: number): void;
    /**
     * The interpreter's open undo group, for a host to arm an idle timeout
     * for or tag its edit reports with: Plain's group, or vi's insert
     * session's. A host edit that splits vi's session starts a new one. Null
     * when none is open, and for other interpreters.
     * @returns {number | null}
     */
    get undoGroupId(): number | null;
    /** @returns {import('./buffer.js').TextBuffer} */
    get buffer(): import("./buffer.js").TextBuffer;
    /** The caret, as a byte offset. @returns {number} */
    get cursor(): number;
    /** Remembered jump positions, oldest first. @returns {number[]} */
    get jumps(): number[];
    /** Host-supplied viewport facts. */
    get viewport(): Readonly<{
        topRow: number;
        height: number;
    }>;
    /** Host-supplied indentation policy, frozen; see `setIndent`. */
    get indent(): Readonly<import("./surface.js").Indent>;
    /** What the host says starts a line comment, or null; see `setLineComment`. */
    get lineComment(): string | null;
    /** The document and its history. @returns {import('./document.js').Document} */
    get doc(): import("./document.js").Document;
    /**
     * What made the text: one object for each undo step now applied, oldest
     * first, after one that stands for the text the editor opened with. Undo
     * takes the last away and redo brings the same object back, so a host can
     * remember something about a step by its identity. A group still open that
     * holds changes is the last step, and keeps its object when it closes.
     * @returns {readonly object[]}
     */
    undoPath(): readonly object[];
    /** @returns {string} */
    text(): string;
    /** Cursor position as a row and byte column. @returns {import('./buffer.js').Point} */
    cursorPoint(): import("./buffer.js").Point;
    /** What a host shows of the interpreter's state. @returns {import('./input.js').Status} */
    status(): import("./input.js").Status;
    /** The interpreter, when it is vi. @returns {Vi} */
    get vi(): Vi;
    /** vi's mode. @returns {number} */
    get mode(): number;
    /** @returns {import('./keymap.js').Keymap} */
    get keymap(): import("./keymap.js").Keymap;
    /** Have vi's keys mean what `keymap` says; see `Vi.setKeymap`. @param {import('./keymap.js').Keymap} keymap @returns {boolean} */
    setKeymap(keymap: import("./keymap.js").Keymap): boolean;
    /** The unnamed register. @returns {import('./buffer.js').Register} */
    get register(): import("./buffer.js").Register;
    /** The macro being recorded. @returns {{ register: string, script: Key[] } | null} */
    get recording(): {
        register: string;
        script: Key[];
    } | null;
    /** Keys of the last buffer-changing command, for `.`. @returns {Key[]} */
    get lastChange(): Key[];
    /**
     * The visual selection as a byte range, inclusive of the character under the
     * cursor — which is what makes `vd` delete what you can see.
     * @returns {[number, number] | null}
     */
    selection(): [number, number] | null;
    /**
     * While vi's insert group is open, the edits this insert session has made
     * so far and still applies, in application order: undo inside the session
     * takes edits out, and redo puts them back. This can include the command
     * that entered insert, such as the deletion from `cw`. A host group open around several
     * sessions undoes them together, but only the current session's edits are
     * returned. Hosts can recognize their own edits by
     * identity. The records are the history's own: read them, never change
     * them.
     * @returns {readonly import('./document.js').ReadonlyEdit[]}
     */
    insertGroupEdits(): readonly import("./document.js").ReadonlyEdit[];
    /**
     * The offset remembered under a named or automatic mark.
     * @param {string} name
     * @returns {number | null}
     */
    mark(name: string): number | null;
    /** Keys of a partially-typed command, for a `showcmd` indicator. @returns {Key[]} */
    pendingKeys(): Key[];
    /**
     * The keys of a half-typed binding, without its count: `g` once `2g` is
     * typed. Empty when the next key is something else, such as an operator's
     * target, the character `f` looks for, or part of a search.
     * @returns {Key[]}
     */
    pendingPath(): Key[];
    /**
     * The `/` or `?` line being typed, for a host that shows it as it does its
     * `:` line; null otherwise. `pendingKeys` holds its keys too.
     * @returns {string | null}
     */
    pendingSearch(): string | null;
    /**
     * Move to a host-supplied location, remembering the position left behind.
     * @param {number} offset
     */
    jumpTo(offset: number): void;
    /**
     * Make the bytes from `start` to `end` vi's visual selection, with the caret
     * at `end`: put `end` first for one that runs backwards. Both are clamped,
     * and with nothing between them only the caret moves.
     *
     * Keys half typed are dropped and an insert session ends, whatever the keymap
     * binds, and a macro being recorded sees none of it. The position left behind
     * goes on the jump list, and `.` repeats an operator on this selection as it
     * does after `gv`.
     * @param {number} start
     * @param {number} end
     * @returns {Effect[]} the change of mode, if there was one
     */
    select(start: number, end: number): Effect[];
    /**
     * Replace the whole buffer, resetting cursor and history-independent state.
     *
     * This is an undo step of its own. An open insert session ends here: what it
     * typed is the step before, and `.` still repeats the change before it.
     * @param {string} text
     * @returns {Edit}
     */
    setText(text: string): Edit;
    /**
     * Apply edits made outside the editor — a formatter's, a language server's —
     * as one undo step of their own.
     *
     * Offsets are UTF-8 byte offsets into the buffer as it stands now, like
     * every other offset here. The edits must not overlap; they may touch, and
     * several may start at the same offset if all but the last are insertions
     * (LSP's rule), in which case they land in list order. Anything else, an
     * offset past the buffer or inside a character, or a `cursorAfter` that
     * names no edit, throws an {@link EditError} and changes nothing.
     *
     * Each edit is first trimmed to the bytes it actually changes, so an edit
     * that rewrites a whole row or the whole buffer with mostly the same text
     * touches only what differs, and one that changes nothing is dropped. A
     * batch that changes nothing returns no effects and leaves no undo step. To
     * turn a formatter's whole-text answer into edits, see `editsBetween`.
     *
     * The caret stays on the character it was on: an insertion exactly at it
     * pushes it along, and a replacement that covers it pulls it to the
     * replacement's start. A visual anchor follows the same rule. Marks and the
     * jump list are carried through by {@link shift}, as for any edit. The
     * remembered column for `j`/`k` survives unless the caret's row or column
     * changed. `.` and macros never see the edits.
     *
     * During an insert session the edits still get their own undo step, so the
     * typing before them and after them undo separately — unless `joinInsert`
     * asks for them to belong to the session, as an accepted completion does.
     * `cursorAfter: i` puts the caret at the end of `edits[i]`'s text instead of
     * carrying it.
     *
     * @param {readonly TextEdit[]} edits
     * @param {{ cursorAfter?: number, joinInsert?: boolean }} [options]
     * @returns {EditEffect[]} one edit effect per changed edit, applied last to
     *   first, so each is in the coordinates of the buffer it was applied to
     */
    applyEdits(edits: readonly TextEdit[], options?: {
        cursorAfter?: number;
        joinInsert?: boolean;
    }): EditEffect[];
    /**
     * Replace the viewport facts. Throws a `RangeError`, changing nothing,
     * unless both are nonnegative integers. The editor keeps a frozen copy.
     * @param {{ topRow: number, height: number }} viewport
     */
    setViewport(viewport: {
        topRow: number;
        height: number;
    }): void;
    /**
     * Replace the indentation policy shift operators use. Throws a
     * `RangeError`, changing nothing, unless both widths are integers from 0 to
     * `MAX_INDENT_WIDTH`. The editor keeps a frozen copy.
     * @param {{ shiftWidth: number, tabWidth: number, useTabs: boolean }} indent
     */
    setIndent(indent: {
        shiftWidth: number;
        tabWidth: number;
        useTabs: boolean;
    }): void;
    /**
     * Say what starts a line comment (`#`, `//`), for `gc`. With null, `gc`
     * rings the bell. Throws a `RangeError`, changing nothing, when the marker
     * is empty or holds ASCII whitespace.
     * @param {string | null} marker
     */
    setLineComment(marker: string | null): void;
    /**
     * Feed one key as the host reported it, Shift and all. vi reads it through
     * `coreKey`.
     * @param {import('./input-key.js').InputKey} input
     * @returns {Effect[]}
     */
    handleInput(input: import("./input-key.js").InputKey): Effect[];
    /**
     * Feed one key in vi's spelling.
     * @param {Key} key
     * @returns {Effect[]}
     */
    handleKey(key: Key): Effect[];
    /**
     * Run an ex line, without its `:`, if it is a substitute command:
     * `[range]s/pattern/replacement/[flags]`. Null means it is some other
     * command, for the host to try.
     *
     * The range is `%`, or one or two of a row number, `.`, `$`, `'<` and `'>`;
     * with none it is the caret's row. The first match on each row is replaced,
     * or every one with the flag `g`; `i` and `I` ignore case and heed it. An
     * empty pattern is the last search, and any other becomes it. The delimiter
     * may be `#` as well as `/`.
     *
     * The whole change is one undo step. The caret goes to the last row changed,
     * and where it was goes on the jump list. `.` and macros never see it. An
     * error, which is a message for the user, changes no text; a pattern that
     * matched nothing still becomes the last search.
     * @param {string} line
     * @returns {Substituted | { error: string } | null}
     */
    substitute(line: string): Substituted | {
        error: string;
    } | null;
    /**
     * @param {readonly Key[]} sequence
     * @returns {Effect[]}
     */
    handleKeys(sequence: readonly Key[]): Effect[];
    /**
     * Feed a key sequence written in vi notation.
     * @param {string} spec
     * @returns {Effect[]}
     */
    typeKeys(spec: string): Effect[];
    #private;
}
export type Key = import("./keys.js").Key;
export type Edit = import("./buffer.js").Edit;
export type TextEdit = import("./surface.js").TextEdit;
export type Input = import("./input.js").Input;
/**
 * What an edit is told as.
 */
export type EditEffect = {
    type: "edit";
    edit: Edit;
};
export type Effect = EditEffect | {
    type: "mode";
    mode: number;
} | {
    type: "scroll";
    scroll: number;
} | {
    type: "prompt";
    text: string;
} | {
    type: "bell";
} | {
    type: "searchFailed";
    message: string;
} | {
    type: "host";
    id: string;
    count: number | null;
} | {
    type: "recordingStarted";
    register: string;
} | {
    type: "recordingStopped";
    register: string;
};
/**
 * What a `:s` did: one edit effect per changed match, applied last to first;
 * how many matches were replaced, ones replaced by the same text included; and
 * how many rows those were on.
 */
export type Substituted = {
    effects: EditEffect[];
    count: number;
    rows: number;
};
import { Plain } from './plain.js';
import { Vi } from './vi.js';
import { Surface } from './surface.js';
