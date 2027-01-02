// vici — a headless vi editing core.
//
// Modes, motions, operators, counts, text objects, visual mode, undo,
// dot-repeat, macros, marks and surround, with no view attached. The whole
// interface is one function: `handleKey(key) -> Effect[]`. Cursor, mode and
// selection are queryable, so they are not duplicated into effects; effects
// are only the things the core genuinely cannot do itself.

export { Editor, EditError } from './editor.js';
export { TextBuffer, shift, invertEdit } from './buffer.js';
export { Document } from './document.js';
export { HostView, MAX_INDENT_WIDTH, Surface } from './surface.js';
export { Vi } from './vi.js';
export { Plain } from './plain.js';
export { inputKey, viKey, coreKey } from './input-key.js';
export { ON_CHAR, PAST_END, OBJ_WORD, OBJ_DELIMITED, OBJ_QUOTED, OBJ_PARAGRAPH } from './motion.js';
export { editsBetween } from './diff.js';
export { bindingHelp, objectDoes, plainHelp } from './help.js';
export { Keymap, vim, layerOf, L_NORMAL, L_OPERATOR, L_VISUAL, L_INSERT, PREFIX } from './keymap.js';
export { keys, key, render, keyText, KeyError } from './keys.js';
export {
  NORMAL,
  INSERT,
  REPLACE,
  VISUAL,
  VISUAL_LINE,
  DELETE,
  CHANGE,
  YANK,
  SHIFT_RIGHT,
  SHIFT_LEFT,
  LOWER,
  UPPER,
  SWAP,
  COMMENT,
  HALF_PAGE_DOWN,
  HALF_PAGE_UP,
  PAGE_DOWN,
  PAGE_UP,
  CENTER,
  TOP,
  BOTTOM,
  B_AWAIT,
  B_HOST,
} from './command.js';

import { Editor } from './editor.js';

/**
 * @param {string} [text]
 * @returns {Editor}
 */
export function createEditor(text = '') {
  return new Editor(text);
}
