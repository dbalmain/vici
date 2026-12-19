// tree-sitter-lua 0.5.0's 195-line scanner, hand-compiled to scanner-VM
// bytecode. The upstream C appears beside its instruction sequences.
//
// Scanner { char ending_char; uint8_t level_count; } is two persistent
// registers, serialized in that order as upstream does. Nothing upstream ever
// stores a non-zero ending_char (create zeroes it and reset_state writes 0),
// so the line-comment branch of scan_comment_content is unreachable from a
// real parse; it is ported anyway, so a deserialized state that carries one
// still scans the way upstream would.
//
// Upstream deserialize returns at once on an empty buffer, keeping whatever
// the payload last held; the VM resets on every deserialize, so an empty
// state restored after a nonzero one is level 0 here and the old level there.
// The replay cannot see this (it resets on an empty upstream state too), and
// no committed trace restores an empty state after a nonzero one.
'use strict';
const ctype = require('../ctype/wctype.utf8.json').classes;
const { Asm } = require('../../spike/scanner-vm/asm.js');

// enum TokenType
const BLOCK_COMMENT_START = 0;
const BLOCK_COMMENT_CONTENT = 1;
const BLOCK_COMMENT_END = 2;
const BLOCK_STRING_START = 3;
const BLOCK_STRING_CONTENT = 4;
const BLOCK_STRING_END = 5;

const R_ENDING_CHAR = 0;                  // persistent: Scanner.ending_char
const R_LEVEL_COUNT = 1;                  // persistent: Scanner.level_count
const R_HIT = 2;                          // a helper's bool result
const R_LEVEL = 3;                        // a helper's local `level`

const C_SPACE = 0;                        // iswspace

const CH = (c) => c.codePointAt(0);

function build() {
  const a = new Asm();
  const resetState = () => a.const_(R_ENDING_CHAR, 0).const_(R_LEVEL_COUNT, 0);

  // if (valid_symbols[BLOCK_STRING_END] && scan_block_end(scanner, lexer)) {
  //   reset_state(scanner);
  //   lexer->result_symbol = BLOCK_STRING_END;
  //   return true;
  // }
  a.label('entry');
  a.ifNValid(BLOCK_STRING_END, 'string_content_check');
  a.call('scan_block_end');
  a.ifCmpI('eq', R_HIT, 0, 'string_content_check');
  resetState();
  a.emit(BLOCK_STRING_END);

  // if (valid_symbols[BLOCK_STRING_CONTENT] && scan_block_content(scanner, lexer)) {
  //   lexer->result_symbol = BLOCK_STRING_CONTENT;
  //   return true;
  // }
  a.label('string_content_check');
  a.ifNValid(BLOCK_STRING_CONTENT, 'comment_end_check');
  a.call('scan_block_content');
  a.ifCmpI('eq', R_HIT, 0, 'comment_end_check');
  a.emit(BLOCK_STRING_CONTENT);

  // if (valid_symbols[BLOCK_COMMENT_END] && scanner->ending_char == 0 && scan_block_end(scanner, lexer)) {
  //   reset_state(scanner);
  //   lexer->result_symbol = BLOCK_COMMENT_END;
  //   return true;
  // }
  a.label('comment_end_check');
  a.ifNValid(BLOCK_COMMENT_END, 'comment_content_check');
  a.ifCmpI('ne', R_ENDING_CHAR, 0, 'comment_content_check');
  a.call('scan_block_end');
  a.ifCmpI('eq', R_HIT, 0, 'comment_content_check');
  resetState();
  a.emit(BLOCK_COMMENT_END);

  // if (valid_symbols[BLOCK_COMMENT_CONTENT] && scan_comment_content(scanner, lexer)) {
  //   return true;
  // }
  //
  // static bool scan_comment_content(Scanner *scanner, TSLexer *lexer) {
  //   if (scanner->ending_char == 0) { // block comment
  //     if (scan_block_content(scanner, lexer)) {
  //       lexer->result_symbol = BLOCK_COMMENT_CONTENT;
  //       return true;
  //     }
  //     return false;
  //   }
  //   while (lexer->lookahead != 0) {
  //     if (lexer->lookahead == scanner->ending_char) {
  //       reset_state(scanner);
  //       lexer->result_symbol = BLOCK_COMMENT_CONTENT;
  //       return true;
  //     }
  //     consume(lexer);
  //   }
  //   return false;
  // }
  a.label('comment_content_check');
  a.ifNValid(BLOCK_COMMENT_CONTENT, 'starts');
  a.ifCmpI('ne', R_ENDING_CHAR, 0, 'comment_line');
  a.call('scan_block_content');
  a.ifCmpI('eq', R_HIT, 0, 'starts');
  a.emit(BLOCK_COMMENT_CONTENT);
  a.label('comment_line').ifChar(0, 'starts');
  a.lookahead(R_LEVEL).ifCmp('eq', R_LEVEL, R_ENDING_CHAR, 'comment_line_end');
  a.advance().jmp('comment_line');
  a.label('comment_line_end');
  resetState();
  a.emit(BLOCK_COMMENT_CONTENT);

  // skip_whitespaces(lexer);
  //
  // if (valid_symbols[BLOCK_STRING_START] && scan_block_start(scanner, lexer)) {
  //   lexer->result_symbol = BLOCK_STRING_START;
  //   return true;
  // }
  a.label('starts');
  a.label('skip_space').ifNClass(C_SPACE, 'string_start_check');
  a.skip().jmp('skip_space');
  a.label('string_start_check');
  a.ifNValid(BLOCK_STRING_START, 'comment_start_check');
  a.call('scan_block_start');
  a.ifCmpI('eq', R_HIT, 0, 'comment_start_check');
  a.emit(BLOCK_STRING_START);

  // if (valid_symbols[BLOCK_COMMENT_START]) {
  //   if (scan_comment_start(scanner, lexer)) {
  //     return true;
  //   }
  // }
  // return false;
  //
  // static bool scan_comment_start(Scanner *scanner, TSLexer *lexer) {
  //   if (consume_char('-', lexer) && consume_char('-', lexer)) {
  //     lexer->mark_end(lexer);
  //     if (scan_block_start(scanner, lexer)) {
  //       lexer->mark_end(lexer);
  //       lexer->result_symbol = BLOCK_COMMENT_START;
  //       return true;
  //     }
  //   }
  //   return false;
  // }
  a.label('comment_start_check');
  a.ifNValid(BLOCK_COMMENT_START, 'fail');
  a.ifNChar(CH('-'), 'fail');
  a.advance();
  a.ifNChar(CH('-'), 'fail');
  a.advance().markEnd();
  a.call('scan_block_start');
  a.ifCmpI('eq', R_HIT, 0, 'fail');
  a.markEnd().emit(BLOCK_COMMENT_START);
  a.label('fail').fail();

  // static bool scan_block_start(Scanner *scanner, TSLexer *lexer) {
  //   if (consume_char('[', lexer)) {
  //     uint8_t level = consume_and_count_char('=', lexer);
  //     if (consume_char('[', lexer)) {
  //       scanner->level_count = level;
  //       return true;
  //     }
  //   }
  //   return false;
  // }
  a.label('scan_block_start').const_(R_HIT, 0);
  a.ifNChar(CH('['), 'block_start_ret');
  a.advance().call('count_equals');
  a.ifNChar(CH('['), 'block_start_ret');
  a.advance().mov(R_LEVEL_COUNT, R_LEVEL).const_(R_HIT, 1);
  a.label('block_start_ret').ret();

  // static bool scan_block_end(Scanner *scanner, TSLexer *lexer) {
  //   if (consume_char(']', lexer)) {
  //     uint8_t level = consume_and_count_char('=', lexer);
  //     if (scanner->level_count == level && consume_char(']', lexer)) {
  //       return true;
  //     }
  //   }
  //   return false;
  // }
  a.label('scan_block_end').const_(R_HIT, 0);
  a.ifNChar(CH(']'), 'block_end_ret');
  a.advance().call('count_equals');
  a.ifCmp('ne', R_LEVEL_COUNT, R_LEVEL, 'block_end_ret');
  a.ifNChar(CH(']'), 'block_end_ret');
  a.advance().const_(R_HIT, 1);
  a.label('block_end_ret').ret();

  // static bool scan_block_content(Scanner *scanner, TSLexer *lexer) {
  //   while (lexer->lookahead != 0) {
  //     if (lexer->lookahead == ']') {
  //       lexer->mark_end(lexer);
  //       if (scan_block_end(scanner, lexer)) {
  //         return true;
  //       }
  //     } else {
  //       consume(lexer);
  //     }
  //   }
  //   return false;
  // }
  a.label('scan_block_content');
  a.label('block_content_loop').ifChar(0, 'block_content_miss');
  a.ifChar(CH(']'), 'block_content_bracket');
  a.advance().jmp('block_content_loop');
  a.label('block_content_bracket').markEnd().call('scan_block_end');
  a.ifCmpI('eq', R_HIT, 0, 'block_content_loop');
  a.ret();
  a.label('block_content_miss').const_(R_HIT, 0).ret();

  // static inline uint8_t consume_and_count_char(char c, TSLexer *lexer) {
  //   uint8_t count = 0;
  //   while (lexer->lookahead == c) {
  //     ++count;
  //     consume(lexer);
  //   }
  //   return count;
  // }
  a.label('count_equals').const_(R_LEVEL, 0);
  a.label('count_equals_loop').ifNChar(CH('='), 'count_equals_ret');
  a.alui('add', R_LEVEL, 1).alui('and', R_LEVEL, 0xff).advance();
  a.jmp('count_equals_loop');
  a.label('count_equals_ret').ret();

  return {
    entry: 0,
    regPersist: (1 << R_ENDING_CHAR) | (1 << R_LEVEL_COUNT),
    stacks: [],
    stackInit: [],
    classes: [ctype.space],
    maps: [],
    strings: [],
    validSets: [],
    jumpTable: [],
    code: a.build(),
  };
}

module.exports = { build };
