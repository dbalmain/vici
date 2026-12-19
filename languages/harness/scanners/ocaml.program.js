// tree-sitter-ocaml 0.26.0's external scanner, hand-compiled to scanner-VM
// bytecode. grammars/ocaml/src/scanner.c is a five-function wrapper; the
// scanner itself is the 588-line grammars/common/scanner.h, whose C appears
// beside its instruction sequences.
//
// State is `in_string` (persistent register R_IN) and the quoted-string id,
// a list of code points (persistent stack S_ID).
//
// Upstream serializes the id with a byte count where it means an element
// count: quoted_string_id_copy and _assign memcpy `length` bytes of an
// int32_t array, so `{sql|` writes 's', 0, 0 and deserialize restores only
// those bytes, leaving the rest of the array as whatever the last scan left
// there. In a linear parse that is the id itself, written by the left
// delimiter's scan, so upstream behaves as if the whole id round-tripped,
// and the port carries the whole id. Two consequences:
//
// - Two ids of one length that agree in their first `length` bytes (`{ab|`
//   and `{ac|`, or `{a|` and `{š|`, since š is 0x161) serialize alike
//   upstream and differently here. A file holding both fails the replay's
//   state bijection.
// - Where a parse deserializes an id after another scan has overwritten the
//   array (an incremental reparse that resumes inside a quoted string, or a
//   GLR version scanning a record brace `{x` between), upstream compares
//   the closing delimiter against stale code points and the port against
//   the id.
//
// Upstream drops the id from its serialization at 1,024 elements; the VM's
// stacks hold 256, so an id past 256 characters halts the scan as false.
//
// scan_comment recurses once per nested `(*`. Every caller resets its
// `last` to 0 before the recursive call, and every return leaves it 0, so
// the frames carry nothing but their count: the port keeps a depth
// register instead of a call stack, which also lifts the VM's 32-call
// bound off comment nesting.
//
// Inside a comment every path advances over the same characters, so a
// divergence shows only where it moves the comment's end. The fixtures in
// harness/fixtures/scanner/ocaml/survivors.ml and char_*.ml are built so
// each branch that can do that does. One cannot: dropping `\'` from
// scan_character's one-character escapes returns 0 at the second quote,
// and the comment loop's quote case then advances over it and scans the
// next character, as keeping the escape would have.
'use strict';
const ctype = require('../ctype/wctype.utf8.json');
const { Asm } = require('../../spike/scanner-vm/asm.js');

// enum TokenType
const COMMENT = 0;
const LEFT_QUOTED_STRING_DELIM = 1;
const RIGHT_QUOTED_STRING_DELIM = 2;
const STRING_DELIM = 3;
const LINE_NUMBER_DIRECTIVE = 4;
const NULL_CHARACTER = 5;
const ERROR_SENTINEL = 6;

const R_IN = 0;                           // scanner->in_string (persistent)
const R_OK = 1;                           // a subroutine's bool result
const R_C = 2;                            // scan_quoted_string_delim_char's c
const R_LA = 3;                           // lookahead scratch
const R_K = 4;                            // the pair-map key
const R_R = 5;                            // scan_quoted_string_delim_char's result
const R_I = 6;                            // scan_right's i
const R_N = 7;                            // quoted_string_id_length
const R_T = 8;                            // scratch
const R_LAST = 9;                         // scan_comment's (and scan_character's) last
const R_DEPTH = 10;                       // scan_comment's recursion depth
const R_SW = 11;                          // scan_comment's switch value

const S_ID = 0;                           // scanner->quoted_string_id

const C_SPACE = 0;                        // iswspace
const C_DIGIT = 1;                        // iswdigit
const C_LOWER_EXT = 2;                    // is_lowercase_ext
const C_IDENT_START = 3;                  // is_identstart
const C_IDENT_CHAR = 4;                   // is_identchar
const C_LOWER_UTF8 = 5;                   // search_lower_utf8_char != 0

const M_PAIR = 0;                         // search_lower_utf8_pair, keyed c << 8 | d - 0x300
const M_UPPER = 1;                        // towupper

const CH = (c) => c.codePointAt(0);
const one = (c) => [CH(c), CH(c)];
const HIGH = 0x7fffffff;

function union(...lists) {
  const pairs = [];
  for (const l of lists) for (let i = 0; i < l.length; i += 2) pairs.push([l[i], l[i + 1]]);
  pairs.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const out = [];
  for (const [lo, hi] of pairs) {
    if (out.length && lo <= out[out.length - 1] + 1) out[out.length - 1] = Math.max(out[out.length - 1], hi);
    else out.push(lo, hi);
  }
  return out;
}

// static const int32_t LOWER_UTF8_CHARS[] -- ocaml/utils/misc.ml's lowercase
// Latin-1 letters plus œ, š and ž. Upstream binary-searches the sorted list;
// a class is the same membership test.
const LOWER_UTF8_CHARS = [
  0xdf, 0xe0, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea,
  0xeb, 0xec, 0xed, 0xee, 0xef, 0xf0, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6,
  0xf8, 0xf9, 0xfa, 0xfb, 0xfc, 0xfd, 0xfe, 0xff, 0x153, 0x161, 0x17e,
];

// static const int32_t LOWER_UTF8_PAIRS[][3] -- a letter and a combining
// diacritic, composed. Upstream only looks one up when the diacritic is in
// 0x300..0x327, so a key fits in c << 8 | (d - 0x300). Every composed value
// is below 0x180 and every key at least 0x6100, so an unmapped key (which
// MAP returns unchanged) cannot be mistaken for a hit.
const LOWER_UTF8_PAIRS = [
  ['a', 0x300, 0xe0], ['a', 0x301, 0xe1], ['a', 0x302, 0xe2], ['a', 0x303, 0xe3],
  ['a', 0x308, 0xe4], ['a', 0x30a, 0xe5], ['c', 0x327, 0xe7], ['e', 0x300, 0xe8],
  ['e', 0x301, 0xe9], ['e', 0x302, 0xea], ['e', 0x308, 0xeb], ['i', 0x300, 0xec],
  ['i', 0x301, 0xed], ['i', 0x302, 0xee], ['i', 0x308, 0xef], ['n', 0x303, 0xf1],
  ['o', 0x300, 0xf2], ['o', 0x301, 0xf3], ['o', 0x302, 0xf4], ['o', 0x303, 0xf5],
  ['o', 0x308, 0xf6], ['s', 0x30c, 0x161], ['u', 0x300, 0xf9], ['u', 0x301, 0xfa],
  ['u', 0x302, 0xfb], ['u', 0x308, 0xfc], ['y', 0x301, 0xfd], ['y', 0x308, 0xff],
  ['z', 0x30c, 0x17e],
];
const PAIR_FLOOR = 0x1000;

function pairMap() {
  const out = [];
  for (const [c, d, r] of LOWER_UTF8_PAIRS) {
    const key = (CH(c) << 8) | (d - 0x300);
    out.push(key, key, r - key);
  }
  return out;
}

function build() {
  const a = new Asm();
  let n = 0;
  const fresh = (s) => `${s}_${n++}`;

  // if (last) { last = 0; } else { advance(lexer); }
  const consumeOrClear = () => {
    const clear = fresh('clear'), go = fresh('go');
    a.ifCmpI('ne', R_LAST, 0, clear).advance().jmp(go);
    a.label(clear).const_(R_LAST, 0);
    a.label(go);
  };

  // scan()
  //
  // if (!valid_symbols[ERROR_SENTINEL] &&
  //     valid_symbols[LEFT_QUOTED_STRING_DELIM] &&
  //     (is_lowercase_ext(lexer->lookahead) || lexer->lookahead == '|')) {
  //   lexer->result_symbol = LEFT_QUOTED_STRING_DELIM;
  //   return scan_left_quoted_string_delimiter(scanner, lexer);
  // }
  a.label('entry');
  a.ifValid(ERROR_SENTINEL, 'right_check');
  a.ifNValid(LEFT_QUOTED_STRING_DELIM, 'right_check');
  a.ifClass(C_LOWER_EXT, 'left_go').ifNChar(CH('|'), 'right_check');
  a.label('left_go').call('left');
  a.ifCmpI('eq', R_OK, 0, 'fail').emit(LEFT_QUOTED_STRING_DELIM);

  // if (!valid_symbols[ERROR_SENTINEL] &&
  //     valid_symbols[RIGHT_QUOTED_STRING_DELIM] && (lexer->lookahead == '|')) {
  //   advance(lexer);
  //   lexer->result_symbol = RIGHT_QUOTED_STRING_DELIM;
  //   return scan_right_quoted_string_delimiter(scanner, lexer);
  // }
  a.label('right_check');
  a.ifValid(ERROR_SENTINEL, 'close_string');
  a.ifNValid(RIGHT_QUOTED_STRING_DELIM, 'close_string');
  a.ifNChar(CH('|'), 'close_string').advance().call('right');
  a.ifCmpI('eq', R_OK, 0, 'fail').emit(RIGHT_QUOTED_STRING_DELIM);

  // if (scanner->in_string && valid_symbols[STRING_DELIM] &&
  //     lexer->lookahead == '"') {
  //   advance(lexer);
  //   scanner->in_string = false;
  //   lexer->result_symbol = STRING_DELIM;
  //   return true;
  // }
  a.label('close_string');
  a.ifCmpI('eq', R_IN, 0, 'space');
  a.ifNValid(STRING_DELIM, 'space').ifNChar(CH('"'), 'space');
  a.advance().const_(R_IN, 0).emit(STRING_DELIM);

  // while (iswspace(lexer->lookahead)) {
  //   skip(lexer);
  // }
  a.label('space').ifNClass(C_SPACE, 'spaced').skip().jmp('space');
  a.label('spaced').ifCmpI('ne', R_IN, 0, 'nul');

  // if (!scanner->in_string && valid_symbols[STRING_DELIM] &&
  //     lexer->lookahead == '"') {
  //   advance(lexer);
  //   scanner->in_string = true;
  //   lexer->result_symbol = STRING_DELIM;
  //   return true;
  // }
  a.ifNValid(STRING_DELIM, 'directive').ifNChar(CH('"'), 'directive');
  a.advance().const_(R_IN, 1).emit(STRING_DELIM);

  // if (!scanner->in_string && valid_symbols[LINE_NUMBER_DIRECTIVE] &&
  //     lexer->lookahead == '#' && lexer->get_column(lexer) == 0) {
  //   advance(lexer);
  //   while (lexer->lookahead == ' ' || lexer->lookahead == '\t') advance(lexer);
  //   if (!iswdigit(lexer->lookahead)) return false;
  //   while (iswdigit(lexer->lookahead)) advance(lexer);
  //   while (lexer->lookahead == ' ' || lexer->lookahead == '\t') advance(lexer);
  //   if (lexer->lookahead != '"') return false;
  //   advance(lexer);
  //   while (lexer->lookahead != '\n' && lexer->lookahead != '\r' &&
  //          lexer->lookahead != '"' && !eof(lexer)) advance(lexer);
  //   if (lexer->lookahead != '"') return false;
  //   advance(lexer);
  //   while (lexer->lookahead != '\n' && lexer->lookahead != '\r' &&
  //          !eof(lexer)) advance(lexer);
  //   lexer->result_symbol = LINE_NUMBER_DIRECTIVE;
  //   return true;
  // }
  a.label('directive');
  a.ifNValid(LINE_NUMBER_DIRECTIVE, 'comment').ifNChar(CH('#'), 'comment');
  a.getColumn(R_T).ifCmpI('ne', R_T, 0, 'comment');
  a.advance();
  a.label('dir_blank1').ifChar(CH(' '), 'dir_blank1_go').ifNChar(CH('\t'), 'dir_digits');
  a.label('dir_blank1_go').advance().jmp('dir_blank1');
  a.label('dir_digits').ifNClass(C_DIGIT, 'fail');
  a.label('dir_digit').ifNClass(C_DIGIT, 'dir_blank2').advance().jmp('dir_digit');
  a.label('dir_blank2').ifChar(CH(' '), 'dir_blank2_go').ifNChar(CH('\t'), 'dir_open');
  a.label('dir_blank2_go').advance().jmp('dir_blank2');
  a.label('dir_open').ifNChar(CH('"'), 'fail').advance();
  a.label('dir_name').ifChar(CH('\n'), 'dir_close').ifChar(CH('\r'), 'dir_close');
  a.ifChar(CH('"'), 'dir_close').ifEof('dir_close').advance().jmp('dir_name');
  a.label('dir_close').ifNChar(CH('"'), 'fail').advance();
  a.label('dir_rest').ifChar(CH('\n'), 'dir_done').ifChar(CH('\r'), 'dir_done');
  a.ifEof('dir_done').advance().jmp('dir_rest');
  a.label('dir_done').emit(LINE_NUMBER_DIRECTIVE);

  // if (!scanner->in_string && valid_symbols[COMMENT] &&
  //     lexer->lookahead == '(') {
  //   advance(lexer);
  //   lexer->result_symbol = COMMENT;
  //   return scan_comment(scanner, lexer);
  // }
  //
  // static bool scan_comment(Scanner *scanner, TSLexer *lexer) {
  //   int32_t last = 0;
  //   if (lexer->lookahead != '*') return false;
  //   advance(lexer);
  //   for (;;) {
  //     switch (last ? last : lexer->lookahead) {
  a.label('comment');
  a.ifNValid(COMMENT, 'nul').ifNChar(CH('('), 'nul').advance();
  a.ifNChar(CH('*'), 'fail').advance();
  a.const_(R_LAST, 0).const_(R_DEPTH, 1);
  a.label('cmt_loop').mov(R_SW, R_LAST).ifCmpI('ne', R_LAST, 0, 'cmt_switch');
  a.lookahead(R_SW);
  a.label('cmt_switch');
  a.ifCmpI('eq', R_SW, CH('('), 'cmt_paren');
  a.ifCmpI('eq', R_SW, CH('*'), 'cmt_star');
  a.ifCmpI('eq', R_SW, CH("'"), 'cmt_quote');
  a.ifCmpI('eq', R_SW, CH('"'), 'cmt_string');
  a.ifCmpI('eq', R_SW, CH('{'), 'cmt_brace');
  a.ifCmpI('eq', R_SW, 0, 'cmt_nul');
  a.jmp('cmt_default');

  //       case '(':
  //         if (last) { last = 0; } else { advance(lexer); }
  //         scan_comment(scanner, lexer);
  //         break;
  // The recursive call's own `if (lexer->lookahead != '*') return false;
  // advance(lexer);` opens a level; its `return true` closes one.
  a.label('cmt_paren');
  consumeOrClear();
  a.ifNChar(CH('*'), 'cmt_loop').advance().alui('add', R_DEPTH, 1).jmp('cmt_loop');

  //       case '*':
  //         if (last) { last = 0; } else { advance(lexer); }
  //         if (lexer->lookahead == ')') {
  //           advance(lexer);
  //           return true;
  //         }
  //         break;
  a.label('cmt_star');
  consumeOrClear();
  a.ifNChar(CH(')'), 'cmt_loop').advance().alui('sub', R_DEPTH, 1);
  a.ifCmpI('ne', R_DEPTH, 0, 'cmt_loop').emit(COMMENT);

  //       case '\'':
  //         if (last) { last = 0; } else { advance(lexer); }
  //         last = scan_character(lexer);
  //         break;
  a.label('cmt_quote');
  consumeOrClear();
  a.call('character').jmp('cmt_loop');

  //       case '"':
  //         if (last) { last = 0; } else { advance(lexer); }
  //         scan_string(lexer);
  //         break;
  a.label('cmt_string');
  consumeOrClear();
  a.call('string').jmp('cmt_loop');

  //       case '{':
  //         if (last) { last = 0; } else { advance(lexer); }
  //         if (lexer->lookahead == '%') {
  //           advance(lexer);
  //           if (lexer->lookahead == '%') advance(lexer);
  //           if (scan_extattrident(lexer)) {
  //             while (iswspace(lexer->lookahead)) advance(lexer);
  //           } else {
  //             break;
  //           }
  //         }
  //         if (scan_quoted_string(scanner, lexer)) advance(lexer);
  //         break;
  a.label('cmt_brace');
  consumeOrClear();
  a.ifNChar(CH('%'), 'cmt_quoted').advance();
  a.ifNChar(CH('%'), 'cmt_ext').advance();
  a.label('cmt_ext').call('extattrident').ifCmpI('eq', R_OK, 0, 'cmt_loop');
  a.label('cmt_ext_space').ifNClass(C_SPACE, 'cmt_quoted').advance().jmp('cmt_ext_space');
  a.label('cmt_quoted').call('quoted_string').ifCmpI('eq', R_OK, 0, 'cmt_loop');
  a.advance().jmp('cmt_loop');

  //       case '\0':
  //         if (eof(lexer)) return true;
  //         if (last) { last = 0; } else { advance(lexer); }
  //         break;
  // An end of input inside a nested comment returns true at every level.
  a.label('cmt_nul').ifEof('cmt_eof');
  consumeOrClear();
  a.jmp('cmt_loop');
  a.label('cmt_eof').emit(COMMENT);

  //       default:
  //         if (scan_identifier(lexer) || last) {
  //           last = 0;
  //         } else {
  //           advance(lexer);
  //         }
  //     }
  //   }
  // }
  a.label('cmt_default').call('identifier');
  a.ifCmpI('ne', R_OK, 0, 'cmt_default_clear');
  a.ifCmpI('ne', R_LAST, 0, 'cmt_default_clear');
  a.advance().jmp('cmt_loop');
  a.label('cmt_default_clear').const_(R_LAST, 0).jmp('cmt_loop');

  // if (valid_symbols[NULL_CHARACTER] && lexer->lookahead == '\0' &&
  //     !eof(lexer)) {
  //   advance(lexer);
  //   lexer->result_symbol = NULL_CHARACTER;
  //   return true;
  // }
  // return false;
  a.label('nul').ifNValid(NULL_CHARACTER, 'fail').ifNChar(0, 'fail').ifEof('fail');
  a.advance().emit(NULL_CHARACTER);
  a.label('fail').fail();

  // static inline int32_t scan_quoted_string_delim_char(TSLexer *lexer) {
  //   const int32_t c = lexer->lookahead;
  //   int32_t r;
  //   if (c == '|') return 0;
  //   if (c == '_') { advance(lexer); return c; }
  //   if (c >= 'a' && c <= 'z') {
  //     advance(lexer);
  //     if (lexer->lookahead >= 0x300 && lexer->lookahead <= 0x327 &&
  //         (r = search_lower_utf8_pair(c, lexer->lookahead))) {
  //       advance(lexer);
  //       return r;
  //     } else {
  //       return c;
  //     }
  //   }
  //   if ((r = search_lower_utf8_char(c))) { advance(lexer); return r; }
  //   return 0;
  // }
  // Returns r in R_R.
  a.label('delim_char').lookahead(R_C).const_(R_R, 0);
  a.ifCmpI('eq', R_C, CH('|'), 'delim_done');
  a.ifCmpI('ne', R_C, CH('_'), 'delim_letter');
  a.advance().mov(R_R, R_C).ret();
  a.label('delim_letter');
  a.ifCmpI('lt', R_C, CH('a'), 'delim_latin').ifCmpI('gt', R_C, CH('z'), 'delim_latin');
  a.advance().mov(R_R, R_C).lookahead(R_LA);
  a.ifCmpI('lt', R_LA, 0x300, 'delim_done').ifCmpI('gt', R_LA, 0x327, 'delim_done');
  a.mov(R_K, R_C).alui('shl', R_K, 8).alu('add', R_K, R_LA).alui('sub', R_K, 0x300);
  a.map(M_PAIR, R_T, R_K).ifCmpI('ge', R_T, PAIR_FLOOR, 'delim_done');
  a.advance().mov(R_R, R_T).ret();
  a.label('delim_latin').ifNClass(C_LOWER_UTF8, 'delim_done');
  a.advance().mov(R_R, R_C);
  a.label('delim_done').ret();

  // static bool scan_left_quoted_string_delimiter(Scanner *scanner,
  //                                               TSLexer *lexer) {
  //   int32_t c;
  //   while ((c = scan_quoted_string_delim_char(lexer))) {
  //     quoted_string_id_push(scanner, c);
  //   }
  //   if (lexer->lookahead == '|') {
  //     advance(lexer);
  //     scanner->in_string = true;
  //     return true;
  //   } else {
  //     quoted_string_id_clear(scanner);
  //     return false;
  //   }
  // }
  // The push appends to whatever id is already held; nothing clears it first.
  a.label('left').call('delim_char').ifCmpI('eq', R_R, 0, 'left_bar');
  a.push(S_ID, R_R).jmp('left');
  a.label('left_bar').ifNChar(CH('|'), 'left_no');
  a.advance().const_(R_IN, 1).const_(R_OK, 1).ret();
  a.label('left_no').clear(S_ID).const_(R_OK, 0).ret();

  // static bool scan_right_quoted_string_delimiter(Scanner *scanner,
  //                                                TSLexer *lexer) {
  //   for (size_t i = 0; i < scanner->quoted_string_id_length; i++) {
  //     if (scan_quoted_string_delim_char(lexer) != scanner->quoted_string_id[i]) {
  //       return false;
  //     }
  //   }
  //   if (lexer->lookahead == '}') {
  //     scanner->in_string = false;
  //     quoted_string_id_clear(scanner);
  //     return true;
  //   } else {
  //     return false;
  //   }
  // }
  a.label('right').const_(R_I, 0).len(S_ID, R_N);
  a.label('right_loop').ifCmp('ge', R_I, R_N, 'right_brace');
  a.call('delim_char').getidx(S_ID, R_T, R_I);
  a.ifCmp('ne', R_R, R_T, 'right_no');
  a.alui('add', R_I, 1).jmp('right_loop');
  a.label('right_brace').ifNChar(CH('}'), 'right_no');
  a.const_(R_IN, 0).clear(S_ID).const_(R_OK, 1).ret();
  a.label('right_no').const_(R_OK, 0).ret();

  // static bool scan_quoted_string(Scanner *scanner, TSLexer *lexer) {
  //   if (!scan_left_quoted_string_delimiter(scanner, lexer)) return false;
  //   for (;;) {
  //     switch (lexer->lookahead) {
  //       case '|':
  //         advance(lexer);
  //         if (scan_right_quoted_string_delimiter(scanner, lexer)) return true;
  //         break;
  //       case '\0':
  //         if (eof(lexer)) return false;
  //         advance(lexer);
  //         break;
  //       default:
  //         advance(lexer);
  //     }
  //   }
  // }
  // An end of input here leaves in_string set and the id held, and the
  // comment that called this still returns true, so both are serialized.
  a.label('quoted_string').call('left').ifCmpI('ne', R_OK, 0, 'qs_loop').ret();
  a.label('qs_loop').ifNChar(CH('|'), 'qs_nul');
  a.advance().call('right').ifCmpI('eq', R_OK, 0, 'qs_loop').ret();
  a.label('qs_nul').ifNChar(0, 'qs_next').ifNEof('qs_next');
  a.const_(R_OK, 0).ret();
  a.label('qs_next').advance().jmp('qs_loop');

  // static void scan_string(TSLexer *lexer) {
  //   for (;;) {
  //     switch (lexer->lookahead) {
  //       case '\\': advance(lexer); advance(lexer); break;
  //       case '"': advance(lexer); return;
  //       case '\0': if (eof(lexer)) return; advance(lexer); break;
  //       default: advance(lexer);
  //     }
  //   }
  // }
  a.label('string').ifNChar(CH('\\'), 'str_quote').advance().advance().jmp('string');
  a.label('str_quote').ifNChar(CH('"'), 'str_nul').advance().ret();
  a.label('str_nul').ifNChar(0, 'str_next').ifNEof('str_next').ret();
  a.label('str_next').advance().jmp('string');

  // static int32_t scan_character(TSLexer *lexer) {
  //   int32_t last = 0;
  //   switch (lexer->lookahead) {
  // Returns last in R_LAST.
  a.label('character').const_(R_LAST, 0);
  a.ifChar(CH('\\'), 'chr_escape');
  a.ifChar(CH("'"), 'chr_tail');
  a.ifChar(CH('\r'), 'chr_cr');
  a.ifChar(0, 'chr_nul');
  a.jmp('chr_default');

  //     case '\\':
  //       advance(lexer);
  //       if (iswdigit(lexer->lookahead)) {
  //         advance(lexer);
  //         for (size_t i = 0; i < 2; i++) {
  //           if (!iswdigit(lexer->lookahead)) return 0;
  //           advance(lexer);
  //         }
  //       } else {
  //         switch (lexer->lookahead) {
  //           case 'x':
  //             advance(lexer);
  //             for (size_t i = 0; i < 2; i++) {
  //               if (!iswdigit(lexer->lookahead) &&
  //                   (towupper(lexer->lookahead) < 'A' ||
  //                    towupper(lexer->lookahead) > 'F')) {
  //                 return 0;
  //               }
  //               advance(lexer);
  //             }
  //             break;
  //           case 'o':
  //             advance(lexer);
  //             for (size_t i = 0; i < 3; i++) {
  //               if (!iswdigit(lexer->lookahead) || lexer->lookahead > '7') {
  //                 return 0;
  //               }
  //               advance(lexer);
  //             }
  //             break;
  //           case '\'': case '"': case '\\': case 'n': case 't': case 'b':
  //           case 'r': case ' ':
  //             last = lexer->lookahead;
  //             advance(lexer);
  //             break;
  //           default:
  //             return 0;
  //         }
  //       }
  //       break;
  a.label('chr_escape').advance();
  a.ifNClass(C_DIGIT, 'chr_x').advance();
  for (let i = 0; i < 2; i++) a.ifNClass(C_DIGIT, 'chr_zero').advance();
  a.jmp('chr_tail');
  a.label('chr_x').ifNChar(CH('x'), 'chr_o').advance();
  for (let i = 0; i < 2; i++) {
    const ok = fresh('hex');
    a.ifClass(C_DIGIT, ok);
    a.lookahead(R_T).map(M_UPPER, R_T, R_T);
    a.ifCmpI('lt', R_T, CH('A'), 'chr_zero').ifCmpI('gt', R_T, CH('F'), 'chr_zero');
    a.label(ok).advance();
  }
  a.jmp('chr_tail');
  a.label('chr_o').ifNChar(CH('o'), 'chr_simple').advance();
  for (let i = 0; i < 3; i++) {
    a.ifNClass(C_DIGIT, 'chr_zero').ifChar(CH('8'), 'chr_zero').ifChar(CH('9'), 'chr_zero');
    a.advance();
  }
  a.jmp('chr_tail');
  a.label('chr_simple');
  for (const c of ["'", '"', '\\', 'n', 't', 'b', 'r', ' ']) a.ifChar(CH(c), 'chr_keep');
  a.jmp('chr_zero');

  //     case '\'':
  //       break;
  //     case '\r':
  //       advance(lexer);
  //       while (lexer->lookahead == '\r') advance(lexer);
  //       if (lexer->lookahead != '\n') return 0;
  //       advance(lexer);
  //       break;
  a.label('chr_cr').advance();
  a.label('chr_cr_more').ifNChar(CH('\r'), 'chr_lf').advance().jmp('chr_cr_more');
  a.label('chr_lf').ifNChar(CH('\n'), 'chr_zero').advance().jmp('chr_tail');

  //     case '\0':
  //       if (eof(lexer)) return 0;
  //       advance(lexer);
  //       break;
  a.label('chr_nul').ifEof('chr_zero').advance().jmp('chr_tail');

  //     default:
  //       if (lexer->lookahead < 256) {
  //         last = lexer->lookahead;
  //         advance(lexer);
  //       } else {
  //         return 0;
  //       }
  //   }
  // A decode error reads as -1, which is below 256, so it is kept.
  a.label('chr_default').lookahead(R_T).ifCmpI('ge', R_T, 256, 'chr_zero');
  a.label('chr_keep').lookahead(R_LAST).advance();

  //   if (lexer->lookahead == '\'') {
  //     advance(lexer);
  //     return 0;
  //   }
  //   return last;
  // }
  a.label('chr_tail').ifNChar(CH("'"), 'chr_done').advance();
  a.label('chr_zero').const_(R_LAST, 0);
  a.label('chr_done').ret();

  // static inline bool scan_identifier(TSLexer *lexer) {
  //   if (is_identstart(lexer->lookahead)) {
  //     advance(lexer);
  //     while (is_identchar(lexer->lookahead)) advance(lexer);
  //     return true;
  //   }
  //   return false;
  // }
  a.label('identifier').const_(R_OK, 0).ifNClass(C_IDENT_START, 'ident_done');
  a.const_(R_OK, 1).advance();
  a.label('ident_more').ifNClass(C_IDENT_CHAR, 'ident_done').advance().jmp('ident_more');
  a.label('ident_done').ret();

  // static inline bool scan_extattrident(TSLexer *lexer) {
  //   while (scan_identifier(lexer)) {
  //     if (lexer->lookahead != '.') return true;
  //     advance(lexer);
  //   }
  //   return false;
  // }
  a.label('extattrident').call('identifier').ifCmpI('eq', R_OK, 0, 'ext_done');
  a.ifNChar(CH('.'), 'ext_done').advance().jmp('extattrident');
  a.label('ext_done').ret();

  const lowerExt = union([CH('a'), CH('z')], one('_'), [192, HIGH]);
  return {
    entry: 0,
    regPersist: 1 << R_IN,
    stacks: [{ persist: true }],
    stackInit: [],
    classes: [
      ctype.classes.space,
      ctype.classes.digit,
      lowerExt,
      union(lowerExt, [CH('A'), CH('Z')]),
      union(lowerExt, [CH('A'), CH('Z')], [CH('0'), CH('9')], one("'")),
      union(...LOWER_UTF8_CHARS.map((c) => [c, c])),
    ],
    maps: [pairMap(), ctype.maps.upper],
    strings: [],
    validSets: [],
    jumpTable: [],
    code: a.build(),
  };
}

module.exports = { build };
