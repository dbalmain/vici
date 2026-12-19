// tree-sitter-cmake 0.7.2.post1's 192-line scanner, hand-compiled to
// scanner-VM bytecode. The upstream C appears beside its instruction
// sequences.
//
// struct TreeSitterCMakeState { unsigned level; enum TokenType token; } is two
// persistent registers. `token` names the last bracket token scanned, and it
// is what lets BRACKET_*_CONTENT and BRACKET_*_CLOSE follow their opener. A
// close resets `level` but leaves `token` at the content token; a line comment
// leaves both alone. Both are ported as written.
//
// Upstream's create is ts_malloc, not calloc, so `token` starts undefined, and
// its deserialize of anything but a full 8-byte state resets `level` alone,
// keeping whatever `token` the payload last held. The VM starts every register
// at 0 and resets all of them on an empty deserialize, so R_TOKEN holds
// `token + 1` and 0 means "no bracket token yet". The recorded traces show why
// that matters: before the first bracket token upstream serializes whatever
// ts_malloc left (0x720c in one trace), which no token test matches, while a
// level-0 `[[` serializes all zeros. Holding `token` itself would make those
// one state and accept BRACKET_ARGUMENT_CONTENT at the start of a file. A
// garbage `token` that happens to equal a real one, and a stale `token`
// carried across an empty deserialize, are not reproduced (the second is the
// same bound as lua.program.js).
//
// The garbage differs from one recording run to the next (0x720c, 0x7bdb and
// 0x7b76 so far), so re-recording rewrites every committed CMake trace that
// serializes before its first bracket token, with no change in behaviour. The
// replay's bijection is unaffected: within one run the value is constant.
//
// Five instructions can be removed without any trace noticing, and parser.c
// says why none of them can be observed. Each content token is valid in every
// parse state that can follow its opener, so the BRACKET_*_CONTENT validity
// tests never decide anything once `token` names that opener. Every external
// state that admits BRACKET_COMMENT_OPEN also admits LINE_COMMENT, so the
// first half of the `#` guard is redundant. And neither helper is ever
// entered with R_HIT already set, so their `const_(R_HIT, 0)` only mirrors the
// C's `return false`. The other 52 single-instruction removals each change a
// trace; the stale-`token` and error-recovery fixtures are what reach the
// close helpers' level and second-bracket tests.
'use strict';
const ctype = require('../ctype/wctype.utf8.json').classes;
const { Asm } = require('../../spike/scanner-vm/asm.js');

// enum TokenType
const BRACKET_ARGUMENT_OPEN = 0;
const BRACKET_ARGUMENT_CONTENT = 1;
const BRACKET_ARGUMENT_CLOSE = 2;
const BRACKET_COMMENT_OPEN = 3;
const BRACKET_COMMENT_CONTENT = 4;
const BRACKET_COMMENT_CLOSE = 5;
const LINE_COMMENT = 6;

const R_LEVEL = 0;                        // persistent: state->level
const R_TOKEN = 1;                        // persistent: state->token + 1, 0 for none
const R_HIT = 2;                          // a helper's bool result
const R_COUNT = 3;                        // a helper's local `level`

const C_SPACE = 0;                        // iswspace

const CH = (c) => c.codePointAt(0);
const TOK = (t) => t + 1;                 // R_TOKEN's encoding of state->token

function build() {
  const a = new Asm();

  // skip_wspace(lexer);
  a.label('entry');
  a.label('skip_space').ifNClass(C_SPACE, 'argument_open');
  a.skip().jmp('skip_space');

  // if (valid_symbols[BRACKET_ARGUMENT_OPEN]) {
  //   if (is_open_brackets(payload, lexer)) {
  //     state->token = lexer->result_symbol = BRACKET_ARGUMENT_OPEN;
  //     return true;
  //   }
  // }
  a.label('argument_open');
  a.ifNValid(BRACKET_ARGUMENT_OPEN, 'argument_content');
  a.call('is_open_brackets');
  a.ifCmpI('eq', R_HIT, 0, 'argument_content');
  a.const_(R_TOKEN, TOK(BRACKET_ARGUMENT_OPEN)).emit(BRACKET_ARGUMENT_OPEN);

  // if (valid_symbols[BRACKET_ARGUMENT_CONTENT] &&
  //     state->token == BRACKET_ARGUMENT_OPEN) {
  //   parse_bracketed_content(payload, lexer);
  //   state->token = lexer->result_symbol = BRACKET_ARGUMENT_CONTENT;
  //   return true;
  // }
  a.label('argument_content');
  a.ifNValid(BRACKET_ARGUMENT_CONTENT, 'argument_close');
  a.ifCmpI('ne', R_TOKEN, TOK(BRACKET_ARGUMENT_OPEN), 'argument_close');
  a.call('parse_bracketed_content');
  a.const_(R_TOKEN, TOK(BRACKET_ARGUMENT_CONTENT)).emit(BRACKET_ARGUMENT_CONTENT);

  // if (valid_symbols[BRACKET_ARGUMENT_CLOSE] &&
  //     state->token == BRACKET_ARGUMENT_CONTENT) {
  //   if (is_close_brackets(payload, lexer)) {
  //     lexer->result_symbol = BRACKET_ARGUMENT_CLOSE;
  //     return true;
  //   }
  // }
  a.label('argument_close');
  a.ifNValid(BRACKET_ARGUMENT_CLOSE, 'hash');
  a.ifCmpI('ne', R_TOKEN, TOK(BRACKET_ARGUMENT_CONTENT), 'hash');
  a.call('is_close_brackets');
  a.ifCmpI('eq', R_HIT, 0, 'hash');
  a.emit(BRACKET_ARGUMENT_CLOSE);

  // if (lexer->lookahead == '#') {
  //   if (!valid_symbols[BRACKET_COMMENT_OPEN] && !valid_symbols[LINE_COMMENT]) {
  //     return false;
  //   }
  //   advance(lexer);
  //   if (is_open_brackets(payload, lexer)) {
  //     state->token = lexer->result_symbol = BRACKET_COMMENT_OPEN;
  //     return true;
  //   }
  //   while (lexer->lookahead != '\r' && lexer->lookahead != '\n' &&
  //          lexer->lookahead != '\0') {
  //     advance(lexer);
  //   }
  //   mark_end(lexer);
  //   lexer->result_symbol = LINE_COMMENT;
  //   return true;
  // }
  a.label('hash');
  a.ifNChar(CH('#'), 'comment_content');
  a.ifValid(BRACKET_COMMENT_OPEN, 'hash_open');
  a.ifNValid(LINE_COMMENT, 'fail');
  a.label('hash_open').advance();
  a.call('is_open_brackets');
  a.ifCmpI('eq', R_HIT, 0, 'line_comment');
  a.const_(R_TOKEN, TOK(BRACKET_COMMENT_OPEN)).emit(BRACKET_COMMENT_OPEN);
  a.label('line_comment');
  a.ifChar(CH('\r'), 'line_comment_end');
  a.ifChar(CH('\n'), 'line_comment_end');
  a.ifChar(0, 'line_comment_end');
  a.advance().jmp('line_comment');
  a.label('line_comment_end').markEnd().emit(LINE_COMMENT);

  // if (valid_symbols[BRACKET_COMMENT_CONTENT] &&
  //     state->token == BRACKET_COMMENT_OPEN) {
  //   parse_bracketed_content(payload, lexer);
  //   state->token = lexer->result_symbol = BRACKET_COMMENT_CONTENT;
  //   return true;
  // }
  a.label('comment_content');
  a.ifNValid(BRACKET_COMMENT_CONTENT, 'comment_close');
  a.ifCmpI('ne', R_TOKEN, TOK(BRACKET_COMMENT_OPEN), 'comment_close');
  a.call('parse_bracketed_content');
  a.const_(R_TOKEN, TOK(BRACKET_COMMENT_CONTENT)).emit(BRACKET_COMMENT_CONTENT);

  // if (valid_symbols[BRACKET_COMMENT_CLOSE] &&
  //     state->token == BRACKET_COMMENT_CONTENT) {
  //   if (is_close_brackets(payload, lexer)) {
  //     lexer->result_symbol = BRACKET_COMMENT_CLOSE;
  //     return true;
  //   }
  // }
  // return false;
  a.label('comment_close');
  a.ifNValid(BRACKET_COMMENT_CLOSE, 'fail');
  a.ifCmpI('ne', R_TOKEN, TOK(BRACKET_COMMENT_CONTENT), 'fail');
  a.call('is_close_brackets');
  a.ifCmpI('eq', R_HIT, 0, 'fail');
  a.emit(BRACKET_COMMENT_CLOSE);
  a.label('fail').fail();

  // static bool is_open_brackets(struct TreeSitterCMakeState *state,
  //                              TSLexer *lexer) {
  //   if (lexer->lookahead != '[') {
  //     return false;
  //   }
  //   advance(lexer);
  //   unsigned level = 0;
  //   while (lexer->lookahead == '=') {
  //     ++level;
  //     advance(lexer);
  //   }
  //   if (lexer->lookahead != '[') {
  //     return false;
  //   }
  //   advance_mark(lexer);
  //   state->level = level;
  //   return true;
  // }
  a.label('is_open_brackets').const_(R_HIT, 0);
  a.ifNChar(CH('['), 'open_ret');
  a.advance().call('count_equals');
  a.ifNChar(CH('['), 'open_ret');
  a.advance().markEnd();
  a.mov(R_LEVEL, R_COUNT).const_(R_HIT, 1);
  a.label('open_ret').ret();

  // static void parse_bracketed_content(struct TreeSitterCMakeState *state,
  //                                     TSLexer *lexer) {
  //   while (lexer->lookahead) {
  //     if (lexer->lookahead == ']') {
  //       mark_end(lexer);
  //       unsigned level = 0;
  //       advance(lexer);
  //       while (lexer->lookahead == '=') {
  //         ++level;
  //         advance(lexer);
  //       }
  //       if (level == state->level && lexer->lookahead == ']') {
  //         break;
  //       }
  //     }
  //     advance_mark(lexer);
  //   }
  // }
  a.label('parse_bracketed_content');
  a.label('content_loop').ifChar(0, 'content_ret');
  a.ifNChar(CH(']'), 'content_next');
  a.markEnd().advance().call('count_equals');
  a.ifCmp('ne', R_COUNT, R_LEVEL, 'content_next');
  a.ifChar(CH(']'), 'content_ret');
  a.label('content_next').advance().markEnd().jmp('content_loop');
  a.label('content_ret').ret();

  // static bool is_close_brackets(struct TreeSitterCMakeState *state,
  //                               TSLexer *lexer) {
  //   if (lexer->lookahead != ']') {
  //     return false;
  //   }
  //   unsigned level = 0;
  //   advance(lexer);
  //   while (lexer->lookahead == '=') {
  //     ++level;
  //     advance(lexer);
  //   }
  //   if (level != state->level || lexer->lookahead != ']') {
  //     return false;
  //   }
  //   advance_mark(lexer);
  //   state->level = 0;
  //   return true;
  // }
  a.label('is_close_brackets').const_(R_HIT, 0);
  a.ifNChar(CH(']'), 'close_ret');
  a.advance().call('count_equals');
  a.ifCmp('ne', R_COUNT, R_LEVEL, 'close_ret');
  a.ifNChar(CH(']'), 'close_ret');
  a.advance().markEnd();
  a.const_(R_LEVEL, 0).const_(R_HIT, 1);
  a.label('close_ret').ret();

  // The `while (lexer->lookahead == '=') { ++level; advance(lexer); }` loop
  // shared by the three helpers above, leaving `level` in R_COUNT.
  a.label('count_equals').const_(R_COUNT, 0);
  a.label('count_equals_loop').ifNChar(CH('='), 'count_equals_ret');
  a.alui('add', R_COUNT, 1).advance();
  a.jmp('count_equals_loop');
  a.label('count_equals_ret').ret();

  return {
    entry: 0,
    regPersist: (1 << R_LEVEL) | (1 << R_TOKEN),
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
