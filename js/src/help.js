// What each binding does, in words, for a host that shows its keys.
//
// The words come from the binding rather than from the key, so a command moved
// to another key keeps them. Rust's `help.rs` says the same, and
// `tests/fixtures/help.txt` holds both to it.

import * as C from './command.js';
import * as M from './motion.js';
import { plainBindings } from './plain.js';

/** @typedef {import('./keymap.js').Binding} Binding */
/** @typedef {import('./motion.js').Motion} Motion */
/** @typedef {import('./input-key.js').InputKey} InputKey */
/** @typedef {import('./plain.js').PlainOp} PlainOp */
/** @typedef {{ does: string, group: string }} Help */
/** @typedef {{ key: InputKey, does: string, group: string, extends: boolean }} PlainKeyHelp */

/** @param {string} group @param {string} does @returns {Help} */
const help = (group, does) => ({ does, group });

const OPERATORS = {
  [C.DELETE]: 'delete',
  [C.CHANGE]: 'change',
  [C.YANK]: 'copy',
  [C.SHIFT_RIGHT]: 'indent',
  [C.SHIFT_LEFT]: 'unindent',
  [C.LOWER]: 'make lowercase',
  [C.UPPER]: 'make uppercase',
  [C.SWAP]: 'swap case',
  [C.COMMENT]: 'comment or uncomment',
};

/** @type {Record<number, string>} */
const MOVES = {
  [M.LEFT]: 'left',
  [M.RIGHT]: 'right',
  [M.DOWN]: 'down',
  [M.UP]: 'up',
  [M.FIRST_COLUMN]: 'start of the line',
  [M.FIRST_NON_BLANK]: 'first character of the line, after any spaces',
  [M.LAST_COLUMN]: 'end of the line',
  [M.FIND]: 'to a character on the line',
  [M.GOTO_ROW]: 'last line, or the line whose number came first',
  [M.GOTO_FIRST_ROW]: 'first line, or the line whose number came first',
  [M.MATCH_PAIR]: 'matching bracket or quote',
  [M.SCREEN_TOP]: 'top of the screen',
  [M.SCREEN_MIDDLE]: 'middle of the screen',
  [M.SCREEN_BOTTOM]: 'bottom of the screen',
  [M.MARK]: 'to a mark',
  [M.TO_OFFSET]: 'to a place in the text',
};

/** @param {Motion} motion @returns {Help} */
function motionHelp(motion) {
  switch (motion.k) {
    case M.WORD_FORWARD:
      return help('Move', motion.big ? 'next word, counting only spaces as gaps' : 'next word');
    case M.WORD_BACKWARD:
      return help('Move', motion.big ? 'previous word, counting only spaces as gaps' : 'previous word');
    case M.WORD_END:
      return help('Move', motion.big ? 'end of the word, counting only spaces as gaps' : 'end of the word');
    case M.PARAGRAPH:
      return help('Move', motion.backward ? 'previous blank line' : 'next blank line');
    case M.REPEAT_FIND:
      return help('Move', `repeat the last search for a character on the line${motion.reverse ? ', the other way' : ''}`);
    case M.SEARCH:
      return help('Search', 'to a match');
    case M.SEARCH_WORD:
      return help('Search', `${motion.backward ? 'previous' : 'next'} use of this ${motion.whole ? 'word' : 'text'}`);
    case M.REPEAT_SEARCH:
      return help('Search', motion.reverse ? 'previous match' : 'next match');
    case M.SCREEN_TOP:
    case M.SCREEN_MIDDLE:
    case M.SCREEN_BOTTOM:
      return help('Screen', MOVES[motion.k]);
    default:
      return help('Move', MOVES[motion.k]);
  }
}

/** @param {Binding} binding @returns {Help} */
function awaitHelp(binding) {
  switch (binding.await) {
    case C.AWAIT_FIND:
      if (binding.till) return help('Move', binding.backward ? 'back to just after … on the line' : 'up to the next … on the line');
      return help('Move', `to the ${binding.backward ? 'previous' : 'next'} … on the line`);
    case C.AWAIT_REPLACE_CHAR:
      return help('Change', 'replace the character with …');
    case C.AWAIT_RECORD:
      return help('Repeat', 'record keys as …');
    case C.AWAIT_PLAY:
      return help('Repeat', 'play the keys recorded as …');
    case C.AWAIT_SET_MARK:
      return help('Move', 'mark this place as …');
    case C.AWAIT_GOTO_MARK:
      return help('Move', binding.exact ? 'to mark …' : 'to the line of mark …');
    case C.AWAIT_SURROUND_TARGET:
      return help('Change', 'the pair of … around the cursor');
    case C.AWAIT_SURROUND_TO:
      return help('Change', 'change the pair to …');
    default:
      return help('Change', 'surround with …');
  }
}

const INSERTS = {
  [C.AT_CURSOR]: 'insert before the cursor',
  [C.AT_AFTER]: 'insert after the cursor',
  [C.AT_FIRST_NON_BLANK]: "insert before the line's first character",
  [C.AT_END_OF_ROW]: 'insert at the end of the line',
  [C.AT_ROW_BELOW]: 'insert on a new line below',
  [C.AT_ROW_ABOVE]: 'insert on a new line above',
};

const SCROLLS = {
  [C.HALF_PAGE_DOWN]: 'half a page down',
  [C.HALF_PAGE_UP]: 'half a page up',
  [C.PAGE_DOWN]: 'page down',
  [C.PAGE_UP]: 'page up',
  [C.CENTER]: 'put this line in the middle',
  [C.TOP]: 'put this line at the top',
  [C.BOTTOM]: 'put this line at the bottom',
};

/** Commands whose words don't depend on what they hold. @type {Record<number, Help>} */
const COMMANDS = {
  [C.SELECT_OBJECT]: help('Select', 'select a text object'),
  [C.ENTER_REPLACE]: help('Insert', 'type over the text'),
  [C.RESELECT_VISUAL]: help('Select', 'select the last selection again'),
  [C.ENTER_NORMAL]: help('Modes', 'cancel, or back to normal mode'),
  [C.ABORT_INSERT]: help('Modes', "back to normal mode, leaving a count's repeats out"),
  [C.REPLACE_CHAR]: help('Change', 'replace the character'),
  [C.CHANGE_SURROUND]: help('Change', 'change the pair around the cursor'),
  [C.DELETE_SURROUND]: help('Change', 'delete the pair around the cursor'),
  [C.SURROUND_SELECTION]: help('Change', 'surround the selection'),
  [C.JOIN_ROWS]: help('Change', 'join the next line to this one'),
  [C.JOIN_SELECTION]: help('Change', 'join the selected lines'),
  [C.SWAP_CASE]: help('Change', "swap the character's case"),
  [C.UNDO]: help('Repeat', 'undo'),
  [C.REDO]: help('Repeat', 'redo'),
  [C.REPEAT]: help('Repeat', 'repeat the last change'),
  [C.RECORD_MACRO]: help('Repeat', 'record keys'),
  [C.PLAY_MACRO]: help('Repeat', 'play recorded keys'),
  [C.SET_MARK]: help('Move', 'mark this place'),
  [C.JUMP_BACK]: help('Move', 'back to where you jumped from'),
  [C.JUMP_FORWARD]: help('Move', 'forward to where you jumped back from'),
  [C.COMMAND_PROMPT]: help('Commands', 'type a command'),
  [C.INSERT_NEWLINE]: help('Insert', 'a new line'),
  [C.DELETE_BACK]: help('Change', 'delete the character before'),
  [C.DELETE_WORD_BACK]: help('Change', 'delete the word before'),
  [C.DELETE_LINE_BACK]: help('Change', 'delete back to the start of the line'),
};

/** @param {any} command @returns {Help} */
function commandHelp(command) {
  switch (command.c) {
    case C.MOVE:
      return motionHelp(command.motion);
    case C.OPERATE: {
      const toEnd = command.target.t === C.T_MOTION && command.target.motion.k === M.LAST_COLUMN;
      const whole = toEnd && (command.operator === C.DELETE || command.operator === C.CHANGE);
      return help('Change', `${OPERATORS[command.operator]}${whole ? ' to the end of the line' : ''}`);
    }
    case C.ENTER_INSERT:
      return help('Insert', INSERTS[command.at]);
    case C.ENTER_VISUAL:
      return help('Select', command.kind === C.VISUAL_LINE ? 'select lines' : 'select characters');
    case C.DELETE_CHAR:
      return help('Change', command.before ? 'delete the character before' : 'delete the character');
    case C.PUT:
      return help('Change', `paste ${command.before ? 'before' : 'after'} the cursor`);
    case C.SCROLL:
      return help('Screen', SCROLLS[command.scroll]);
    case C.INSERT_TEXT:
      return help('Insert', command.text === '\t' ? 'a tab' : 'a character');
    case C.HOST:
      return help('Commands', command.id);
    default:
      return COMMANDS[command.c];
  }
}

/**
 * What a binding does, and the heading to list it under.
 * @param {Binding} binding
 * @returns {Help}
 */
export function bindingHelp(binding) {
  switch (binding.b) {
    case C.B_COMMAND:
      return commandHelp(binding.command);
    case C.B_OPERATOR:
      return help('Change', OPERATORS[binding.operator]);
    case C.B_MOTION:
      return motionHelp(binding.motion);
    case C.B_SCOPE:
      return help('Select', `${binding.around ? 'around' : 'inside'} a text object`);
    case C.B_AWAIT:
      return awaitHelp(binding);
    case C.B_SEARCH:
      return help('Search', `search ${binding.backward ? 'backward' : 'forward'}`);
    default:
      return help(binding.group, binding.does);
  }
}

/**
 * What a text object covers, for a list of the keys after `i` and `a`.
 * @param {import('./motion.js').TextObject} object
 * @returns {string}
 */
export function objectDoes(object) {
  switch (object.o) {
    case M.OBJ_WORD:
      return object.big ? 'word, counting only spaces as gaps' : 'word';
    case M.OBJ_DELIMITED:
      return `${object.open} ${object.close} pair`;
    case M.OBJ_QUOTED:
      return `${object.quote} ${object.quote} quotes`;
    case M.OBJ_PARAGRAPH:
      return 'paragraph';
  }
}

/** @type {Record<string, Help>} */
const PLAIN_OPS = {
  moveLeft: help('Move', 'left'),
  moveRight: help('Move', 'right'),
  moveUp: help('Move', 'up'),
  moveDown: help('Move', 'down'),
  moveWordLeft: help('Move', 'previous word'),
  moveWordRight: help('Move', 'next word'),
  moveRowStart: help('Move', 'start of the line'),
  moveRowEnd: help('Move', 'end of the line'),
  moveDocStart: help('Move', 'start of the text'),
  moveDocEnd: help('Move', 'end of the text'),
  pageUp: help('Move', 'page up'),
  pageDown: help('Move', 'page down'),
  selectAll: help('Select', 'select all'),
  deleteBack: help('Change', 'delete the character before'),
  deleteForward: help('Change', 'delete the character'),
  deleteWordBack: help('Change', 'delete the word before'),
  deleteWordForward: help('Change', 'delete the word after'),
  indent: help('Change', 'indent the selected lines'),
  dedent: help('Change', 'unindent the selected lines'),
  insertNewline: help('Insert', 'a new line'),
  undo: help('Repeat', 'undo'),
  redo: help('Repeat', 'redo'),
};

/**
 * `Plain`'s key bindings and what each does, in display order.
 * @returns {PlainKeyHelp[]}
 */
export function plainHelp() {
  return plainBindings().map((spec) => {
    const action = PLAIN_OPS[spec.op(false).op];
    return {
      key: { ...spec.key },
      does: action.does,
      group: action.group,
      extends: spec.shift === 'extend',
    };
  });
}
