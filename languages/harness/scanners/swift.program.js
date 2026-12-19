// tree-sitter-swift 0.7.4's scanner, hand-compiled to scanner-VM bytecode. The
// upstream C appears beside its instruction sequences.
//
// State is one uint32, ongoing_raw_str_hash_count: a persistent register.
// Upstream serializes it as four big-endian bytes and the VM as SLEB128; the
// replay requires a bijection between the two, not equal bytes. Upstream's
// deserialize sign-extends each byte, so a count of 128 or more restores
// changed (see `entry`); scanner_hashes_127/128.swift pin the boundary.
//
// Upstream's tables become VM maps keyed by index: OPERATORS[op][i] is map
// M_OPS at op * 16 + i, RESERVED_OPS[op][i] is M_RES at op * 4 + i, and
// DIRECTIVES[d][i] is M_DIR at d * 8 + i, each including the terminating 0.
// OP_ILLEGAL_TERMINATORS and OP_SYMBOLS are M_ILL and M_SYM at op.
//
// eat_operators keeps its candidates in an array it compacts by swapping the
// last entry into a removed slot. Every candidate is still visited once per
// character, and the only lexer call a candidate makes is the mark_end at its
// terminator, where no two candidates can terminate on the same character. So
// visiting order cannot change the lexer calls, and the port keeps the
// candidates as a bitmask visited in index order. The reserved-operator array
// holds 0, 1 or 2; the port keeps it as two masks, nonzero and equal to 2.
//
// Two paths in eat_whitespace are dead upstream and are not transcribed. Its
// comment loop is entered only on a '/', and eat_comment on a '/' returns
// either a block comment, end of file, or CONTINUE_PARSING_SLASH_CONSUMED,
// and the loop returns on all three. So the single-line-comment branch and
// the eat_operators call after the loop never run.
//
// One divergence, at end of input only. find_possible_compiler_directive
// keeps a directive alive when its terminator meets lookahead 0, so `#if` as
// the last bytes of a file reads DIRECTIVES[d] past its terminator. The port
// ends a directive at its terminator. No corpus file ends that way.
//
// Upstream deserialize keeps the payload when the buffer is shorter than four
// bytes, so an empty state restored after a nonzero hash count keeps that
// count; the VM resets on every deserialize. The replay resets on an empty
// upstream state as well, so it cannot see this, and no committed trace
// restores an empty state after a nonzero one.
'use strict';
const fs = require('fs');
const path = require('path');
const { Asm } = require('../../spike/scanner-vm/asm.js');

const CTYPE = path.join(__dirname, '..', 'ctype', 'wctype.utf8.json');

// enum TokenType
const BLOCK_COMMENT = 0;
const RAW_STR_PART = 1;
const RAW_STR_CONTINUING_INDICATOR = 2;
const RAW_STR_END_PART = 3;
const IMPLICIT_SEMI = 4;
const EXPLICIT_SEMI = 5;
const ARROW_OPERATOR = 6;
const DOT_OPERATOR = 7;
const CONJUNCTION_OPERATOR = 8;
const DISJUNCTION_OPERATOR = 9;
const NIL_COALESCING_OPERATOR = 10;
const DOUBLE_OPTIONAL = 11;
const EQUAL_SIGN = 12;
const EQ_EQ = 13;
const PLUS_THEN_WS = 14;
const MINUS_THEN_WS = 15;
const BANG = 16;
const THROWS_KEYWORD = 17;
const RETHROWS_KEYWORD = 18;
const DEFAULT_KEYWORD = 19;
const WHERE_KEYWORD = 20;
const ELSE_KEYWORD = 21;
const CATCH_KEYWORD = 22;
const AS_KEYWORD = 23;
const AS_QUEST = 24;
const AS_BANG = 25;
const ASYNC_KEYWORD = 26;
const CUSTOM_OPERATOR = 27;
const HASH_SYMBOL = 28;
const DIRECTIVE_IF = 29;
const DIRECTIVE_ELSEIF = 30;
const DIRECTIVE_ELSE = 31;
const DIRECTIVE_ENDIF = 32;
const FAKE_TRY_BANG = 33;

// enum OperatorIndex, with OPERATORS, OP_ILLEGAL_TERMINATORS and OP_SYMBOLS.
const ALPHANUMERIC = 0;
const OPERATOR_SYMBOLS = 1;
const OPERATOR_OR_DOT = 2;
const NON_WHITESPACE = 3;
const OPERATORS = [
  ['->', OPERATOR_SYMBOLS, ARROW_OPERATOR],
  ['.', OPERATOR_OR_DOT, DOT_OPERATOR],
  ['&&', OPERATOR_SYMBOLS, CONJUNCTION_OPERATOR],
  ['||', OPERATOR_SYMBOLS, DISJUNCTION_OPERATOR],
  ['??', OPERATOR_SYMBOLS, NIL_COALESCING_OPERATOR],
  ['=', OPERATOR_SYMBOLS, EQUAL_SIGN],
  ['==', OPERATOR_SYMBOLS, EQ_EQ],
  ['+', NON_WHITESPACE, PLUS_THEN_WS],
  ['-', NON_WHITESPACE, MINUS_THEN_WS],
  ['!', OPERATOR_SYMBOLS, BANG],
  ['throws', ALPHANUMERIC, THROWS_KEYWORD],
  ['rethrows', ALPHANUMERIC, RETHROWS_KEYWORD],
  ['default', ALPHANUMERIC, DEFAULT_KEYWORD],
  ['where', ALPHANUMERIC, WHERE_KEYWORD],
  ['else', ALPHANUMERIC, ELSE_KEYWORD],
  ['catch', ALPHANUMERIC, CATCH_KEYWORD],
  ['as', ALPHANUMERIC, AS_KEYWORD],
  ['as?', OPERATOR_SYMBOLS, AS_QUEST],
  ['as!', OPERATOR_SYMBOLS, AS_BANG],
  ['async', ALPHANUMERIC, ASYNC_KEYWORD],
];
const OP_BANG = 9;
const OP_COUNT = OPERATORS.length;

const RESERVED_OPS = [
  '/', '=', '-', '+', '!', '*', '%', '<', '>', '&', '|', '^', '?', '~', '.',
  '..', '->', '/*', '*/', '+=', '-=', '*=', '/=', '%=', '>>', '<<', '++', '--',
  '===', '...', '..<',
];

const DIRECTIVES = ['if', 'elseif', 'else', 'endif'];
const DIRECTIVE_SYMBOLS = [DIRECTIVE_IF, DIRECTIVE_ELSEIF, DIRECTIVE_ELSE, DIRECTIVE_ENDIF];

// enum ParseDirective
const CONTINUE_NOTHING = 0;
const CONTINUE_TOKEN = 1;
const CONTINUE_SLASH = 2;
const STOP_NOTHING = 3;
const STOP_TOKEN = 4;
const STOP_EOF = 5;

// Maps.
const M_OPS = 0;
const M_RES = 1;
const M_DIR = 2;
const M_ILL = 3;
const M_SYM = 4;

// Class table slots.
const C_SPACE = 0;                        // iswspace
const C_ALNUM = 1;                        // iswalnum
const C_OPCHAR = 2;                       // eat_operators' terminator switch
const C_LEGAL = 3;                        // is_legal_custom_operator: always
const C_OPHEAD = 4;                       // ... the Unicode ranges, always
const C_OPCOMB = 5;                       // ... combining marks, not first

// Registers. R_HASH persists; the rest are locals.
const R_HASH = 0;                         // ongoing_raw_str_hash_count
const R_IMM = 1;                          // token_is_immediate
const R_WSDIR = 2;                        // eat_whitespace's directive
const R_WSRES = 3;                        // ... and its symbol
const R_HASWS = 4;                        // has_ws_result
const R_CDIR = 5;                         // eat_comment's directive
const R_ME = 6;                           // eat_operators: mark_end
const R_PRIOR = 7;                        // ... prior_char
const R_OPSYM = 8;                        // ... *symbol_result
const R_FIRST = 9;                        // ... first_char
const R_PCUST = 10;                       // ... possible_custom_operator
const R_CANDS = 11;                       // ... possible_operators, as a mask
const R_NCAND = 12;                       // ... possible_operator_count
const R_RALIVE = 13;                      // ... reserved_operators != 0
const R_RTWO = 14;                        // ... reserved_operators == 2
const R_LAST = 15;                        // ... last_examined_char
const R_SIDX = 16;                        // str_idx
const R_FULL = 17;                        // full_match
const R_I = 18;                           // loop index
const R_T = 19;                           // scratch
const R_T2 = 20;                          // scratch
const R_LA = 21;                          // lookahead
const R_LI = 22;                          // is_legal_custom_operator: char_idx
const R_CUR = 23;                         // ... cur_char
const R_LEGAL = 24;                       // ... result
const R_SEMIV = 25;                       // semi_is_valid
const R_CMARK = 26;                       // eat_comment: mark_end
const R_DEPTH = 27;                       // ... nesting_depth
const R_STAR = 28;                        // ... after_star
const R_HC = 29;                          // eat_raw_str_part: hash_count
const R_C = 30;                           // a table byte
const R_ENC = 31;                         // encountered_ops

const CH = (c) => c.codePointAt(0);
const one = (c) => [CH(c), CH(c)];

function chars(s) {
  const out = [];
  for (const c of [...s].map(CH).sort((x, y) => x - y)) out.push(c, c);
  return union(out);
}

function union(...lists) {
  const pairs = [];
  for (const l of lists) for (let i = 0; i < l.length; i += 2) pairs.push([l[i], l[i + 1]]);
  pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out = [];
  for (const [lo, hi] of pairs) {
    if (out.length && lo <= out[out.length - 1] + 1) {
      if (hi > out[out.length - 1]) out[out.length - 1] = hi;
    } else {
      out.push(lo, hi);
    }
  }
  return out;
}

// A map of `key -> value` points as [lo, hi, delta] runs.
function pointMap(entries) {
  return entries.sort((a, b) => a[0] - b[0]).map(([k, v]) => [k, k, v - k]).flat();
}

function stringTable(strings, stride) {
  const entries = [];
  strings.forEach((s, i) => {
    if (s.length + 1 > stride) throw new Error(`${s} exceeds stride ${stride}`);
    for (let j = 0; j <= s.length; j++) entries.push([i * stride + j, j < s.length ? CH(s[j]) : 0]);
  });
  return pointMap(entries);
}

// is_legal_custom_operator's Unicode ranges.
const OPHEAD = [
  0x00A1, 0x00A7, 0x00A9, 0x00A9, 0x00AB, 0x00AC, 0x00AE, 0x00AE,
  0x00B0, 0x00B1, 0x00B6, 0x00B6, 0x00BB, 0x00BB, 0x00BF, 0x00BF,
  0x00D7, 0x00D7, 0x00F7, 0x00F7, 0x2016, 0x2017, 0x2020, 0x2027,
  0x2030, 0x203E, 0x2041, 0x2053, 0x2055, 0x205E, 0x2190, 0x23FF,
  0x2500, 0x2775, 0x2794, 0x2BFF, 0x2E00, 0x2E7F, 0x3001, 0x3003,
  0x3008, 0x3020, 0x3030, 0x3030,
];
const OPCOMB = [
  0x0300, 0x036F, 0x1DC0, 0x1DFF, 0x20D0, 0x20FF, 0xFE00, 0xFE0F,
  0xFE20, 0xFE2F, 0xE0100, 0xE01EF,
];

function build() {
  const ctype = JSON.parse(fs.readFileSync(CTYPE, 'utf8')).classes;
  const a = new Asm();

  // bool token_is_immediate = !should_treat_as_wspace(lexer->lookahead);
  // tree-sitter deserializes before every scan, and upstream's deserialize
  // rebuilds the count from `(uint32_t) buffer[i]` with buffer a char*: each
  // byte sign-extends before the shifts and ORs. A count whose byte 3, 2 or 1
  // has its top bit set (128 is the first) comes back with every bit above
  // that byte set, so the count serialized as 00 00 00 80 restores as
  // 0xffffff80. The port applies the same OR to the restored register.
  a.label('entry').mov(R_C, R_HASH);
  for (const o of [0, 8, 16]) {
    a.mov(R_HC, R_C).alui('shl', R_HC, 24 - o).alui('sar', R_HC, 24);
    if (o) a.alui('shl', R_HC, o);
    a.alu('or', R_HASH, R_HC);
  }
  a.const_(R_IMM, 0);
  a.ifClass(C_SPACE, 'scan_ws').ifChar(CH(';'), 'scan_ws');
  a.const_(R_IMM, 1);

  // ws_directive = eat_whitespace(lexer, valid_symbols, &ws_result);
  // if (ws_directive == STOP_PARSING_TOKEN_FOUND) { result = ws_result; return true; }
  // if (STOP_PARSING_NOTHING_FOUND || STOP_PARSING_END_OF_FILE) return false;
  a.label('scan_ws').call('eat_whitespace');
  a.ifCmpI('ne', R_WSDIR, STOP_TOKEN, 'scan_ws_stop');
  a.emitR(R_WSRES);
  a.label('scan_ws_stop').ifCmpI('eq', R_WSDIR, STOP_NOTHING, 'fail');
  a.ifCmpI('eq', R_WSDIR, STOP_EOF, 'fail');

  // bool has_ws_result = (ws_directive == CONTINUE_PARSING_TOKEN_FOUND);
  a.const_(R_HASWS, 0).ifCmpI('ne', R_WSDIR, CONTINUE_TOKEN, 'scan_comment');
  a.const_(R_HASWS, 1);

  // comment = ws_directive == CONTINUE_PARSING_SLASH_CONSUMED
  //   ? ws_directive : eat_comment(lexer, valid_symbols, true, &comment_result);
  // if (comment == STOP_PARSING_TOKEN_FOUND) { mark_end; result = comment_result; return true; }
  // if (comment == STOP_PARSING_END_OF_FILE) return false;
  a.label('scan_comment').mov(R_CDIR, R_WSDIR);
  a.ifCmpI('eq', R_WSDIR, CONTINUE_SLASH, 'scan_ops');
  a.const_(R_CMARK, 1).call('eat_comment');
  a.ifCmpI('ne', R_CDIR, STOP_TOKEN, 'scan_comment_eof');
  a.markEnd().emit(BLOCK_COMMENT);
  a.label('scan_comment_eof').ifCmpI('eq', R_CDIR, STOP_EOF, 'fail');

  // saw_operator = eat_operators(lexer, valid_symbols, !has_ws_result,
  //   token_is_immediate, comment == CONTINUE_PARSING_SLASH_CONSUMED ? '/' : '\0', &operator_result);
  a.label('scan_ops').const_(R_ME, 1).ifCmpI('eq', R_HASWS, 0, 'scan_ops_prior');
  a.const_(R_ME, 0);
  a.label('scan_ops_prior').const_(R_PRIOR, 0);
  a.ifCmpI('ne', R_CDIR, CONTINUE_SLASH, 'scan_ops_call');
  a.const_(R_PRIOR, CH('/'));
  a.label('scan_ops_call').call('eat_operators');

  // if (saw_operator && (!has_ws_result || is_cross_semi_token(operator_result))) {
  //   lexer->result_symbol = operator_result;
  //   if (has_ws_result) lexer->mark_end(lexer);
  //   return true;
  // }
  a.ifCmpI('eq', R_T, 0, 'scan_ws_result');
  a.ifCmpI('eq', R_HASWS, 0, 'scan_op_emit');
  // is_cross_semi_token: ARROW, DOT, EQUAL_SIGN through MINUS_THEN_WS, and
  // THROWS_KEYWORD through CUSTOM_OPERATOR.
  a.ifCmpI('eq', R_OPSYM, ARROW_OPERATOR, 'scan_op_cross');
  a.ifCmpI('eq', R_OPSYM, DOT_OPERATOR, 'scan_op_cross');
  a.ifCmpI('lt', R_OPSYM, EQUAL_SIGN, 'scan_ws_result');
  a.ifCmpI('le', R_OPSYM, MINUS_THEN_WS, 'scan_op_cross');
  a.ifCmpI('lt', R_OPSYM, THROWS_KEYWORD, 'scan_ws_result');
  a.ifCmpI('gt', R_OPSYM, CUSTOM_OPERATOR, 'scan_ws_result');
  a.label('scan_op_cross').markEnd();
  a.label('scan_op_emit').emitR(R_OPSYM);

  // if (has_ws_result) { lexer->result_symbol = ws_result; return true; }
  a.label('scan_ws_result').ifCmpI('eq', R_HASWS, 0, 'raw');
  a.emitR(R_WSRES);

  // ---------------------------------------------------------------- raw strings
  // uint32_t hash_count = state->ongoing_raw_str_hash_count;
  // if (!valid_symbols[RAW_STR_PART]) return false;
  // else if (hash_count == 0) {
  //   while (lexer->lookahead == '#') { hash_count += 1; advance(lexer); }
  //   if (hash_count == 0) return false;
  //   if (lexer->lookahead == '"') advance(lexer);
  //   else if (hash_count == 1) { mark_end; *symbol_result = find_possible_compiler_directive(lexer); return true; }
  //   else return false;
  // } else if (valid_symbols[RAW_STR_CONTINUING_INDICATOR]) {
  // } else return false;
  a.label('raw').ifNValid(RAW_STR_PART, 'fail');
  a.mov(R_HC, R_HASH);
  a.ifCmpI('ne', R_HC, 0, 'raw_continuing');
  a.label('raw_hashes').ifNChar(CH('#'), 'raw_hashes_done');
  a.alui('add', R_HC, 1).advance().jmp('raw_hashes');
  a.label('raw_hashes_done').ifCmpI('eq', R_HC, 0, 'fail');
  a.ifNChar(CH('"'), 'raw_not_quote');
  a.advance().jmp('raw_body');
  a.label('raw_not_quote').ifCmpI('ne', R_HC, 1, 'fail');
  a.markEnd().jmp('directive');
  a.label('raw_continuing').ifNValid(RAW_STR_CONTINUING_INDICATOR, 'fail');

  // while (lexer->lookahead != '\0') {
  //   uint8_t last_char = '\0';
  //   lexer->mark_end(lexer);
  //   while (lexer->lookahead != '#' && lexer->lookahead != '\0') {
  //     last_char = lexer->lookahead;
  //     advance(lexer);
  //     if (last_char != '\\' || lexer->lookahead == '\\') lexer->mark_end(lexer);
  //   }
  a.label('raw_body').ifChar(0, 'fail');
  a.const_(R_LAST, 0).markEnd();
  a.label('raw_run').ifChar(CH('#'), 'raw_run_done').ifChar(0, 'raw_run_done');
  // last_char is uint8_t: the code point's low byte.
  a.lookahead(R_LAST).alui('and', R_LAST, 0xff);
  a.advance();
  a.ifCmpI('ne', R_LAST, CH('\\'), 'raw_run_mark');
  a.ifNChar(CH('\\'), 'raw_run');
  a.label('raw_run_mark').markEnd().jmp('raw_run');

  //   uint32_t current_hash_count = 0;
  //   while (lexer->lookahead == '#' && current_hash_count < hash_count) { current_hash_count += 1; advance(lexer); }
  //   if (current_hash_count == hash_count) {
  //     if (last_char == '\\' && lexer->lookahead == '(') {
  //       *symbol_result = RAW_STR_PART; state->ongoing_raw_str_hash_count = hash_count; return true;
  //     } else if (last_char == '"') {
  //       lexer->mark_end(lexer); *symbol_result = RAW_STR_END_PART;
  //       state->ongoing_raw_str_hash_count = 0; return true;
  //     }
  //   }
  // }
  // return false;
  a.label('raw_run_done').const_(R_I, 0);
  // current_hash_count < hash_count is unsigned: flip both sign bits.
  a.label('raw_close').ifNChar(CH('#'), 'raw_close_done');
  a.mov(R_C, R_I).alui('xor', R_C, -0x80000000).mov(R_ENC, R_HC).alui('xor', R_ENC, -0x80000000);
  a.ifCmp('ge', R_C, R_ENC, 'raw_close_done');
  a.alui('add', R_I, 1).advance().jmp('raw_close');
  a.label('raw_close_done').ifCmp('ne', R_I, R_HC, 'raw_body');
  a.ifCmpI('ne', R_LAST, CH('\\'), 'raw_end');
  a.ifNChar(CH('('), 'raw_end');
  a.mov(R_HASH, R_HC).emit(RAW_STR_PART);
  a.label('raw_end').ifCmpI('ne', R_LAST, CH('"'), 'raw_body');
  a.markEnd().const_(R_HASH, 0).emit(RAW_STR_END_PART);

  // find_possible_compiler_directive. R_CANDS holds possible_directives.
  //   while (true) {
  //     for each possible dir_idx {
  //       uint8_t expected_char = DIRECTIVES[dir_idx][str_idx];
  //       if (expected_char == '\0') { full_match = dir_idx; lexer->mark_end(lexer); }
  //       if (expected_char != lexer->lookahead) { possible_directives[dir_idx] = false; continue; }
  //     }
  //     if (no directive is possible) break;
  //     lexer->advance(lexer, false); str_idx += 1;
  //   }
  //   return full_match == -1 ? HASH_SYMBOL : DIRECTIVE_SYMBOLS[full_match];
  a.label('directive').const_(R_CANDS, 0xf).const_(R_SIDX, 0).const_(R_FULL, -1);
  a.label('dir_round').const_(R_I, 0);
  a.label('dir_each').ifCmpI('ge', R_I, DIRECTIVES.length, 'dir_counted');
  a.const_(R_T, 1).alu('shl', R_T, R_I);
  a.mov(R_T2, R_CANDS).alu('and', R_T2, R_T);
  a.ifCmpI('eq', R_T2, 0, 'dir_next');
  a.mov(R_C, R_I).alui('shl', R_C, 3).alu('add', R_C, R_SIDX).map(M_DIR, R_C, R_C);
  a.ifCmpI('ne', R_C, 0, 'dir_cmp');
  a.mov(R_FULL, R_I).markEnd();
  // The divergence in the header: a terminated directive ends here, even
  // when the lookahead is 0.
  a.jmp('dir_drop');
  a.label('dir_cmp').lookahead(R_LA).ifCmp('eq', R_C, R_LA, 'dir_next');
  a.label('dir_drop').alu('xor', R_CANDS, R_T);
  a.label('dir_next').alui('add', R_I, 1).jmp('dir_each');
  a.label('dir_counted').ifCmpI('eq', R_CANDS, 0, 'dir_done');
  a.advance().alui('add', R_SIDX, 1).jmp('dir_round');
  a.label('dir_done').ifCmpI('ne', R_FULL, -1, 'dir_found');
  a.emit(HASH_SYMBOL);
  a.label('dir_found').ifCmpI('eq', R_FULL, 0, 'dir_if');
  a.ifCmpI('eq', R_FULL, 1, 'dir_elseif');
  a.ifCmpI('eq', R_FULL, 2, 'dir_else');
  a.emit(DIRECTIVE_SYMBOLS[3]);
  a.label('dir_if').emit(DIRECTIVE_SYMBOLS[0]);
  a.label('dir_elseif').emit(DIRECTIVE_SYMBOLS[1]);
  a.label('dir_else').emit(DIRECTIVE_SYMBOLS[2]);

  a.label('fail').fail();

  // ------------------------------------------------------------ eat_whitespace
  // Out: R_WSDIR, and R_WSRES when R_WSDIR carries a token.
  //
  // bool semi_is_valid = valid_symbols[IMPLICIT_SEMI] && valid_symbols[EXPLICIT_SEMI];
  // while (should_treat_as_wspace(lookahead = lexer->lookahead)) {
  //   if (lookahead == ';') {
  //     if (semi_is_valid) { ws_directive = STOP_PARSING_TOKEN_FOUND; lexer->advance(lexer, false); }
  //     break;
  //   }
  //   lexer->advance(lexer, true);
  //   lexer->mark_end(lexer);
  //   if (ws_directive == CONTINUE_PARSING_NOTHING_FOUND && (lookahead == '\n' || lookahead == '\r'))
  //     ws_directive = CONTINUE_PARSING_TOKEN_FOUND;
  // }
  a.label('eat_whitespace').const_(R_WSDIR, CONTINUE_NOTHING).const_(R_SEMIV, 0);
  a.ifNValid(IMPLICIT_SEMI, 'ws_loop').ifNValid(EXPLICIT_SEMI, 'ws_loop');
  a.const_(R_SEMIV, 1);
  a.label('ws_loop').lookahead(R_LA);
  a.ifChar(CH(';'), 'ws_semi');
  a.ifNClass(C_SPACE, 'ws_done');
  a.skip().markEnd();
  a.ifCmpI('ne', R_WSDIR, CONTINUE_NOTHING, 'ws_loop');
  a.ifCmpI('eq', R_LA, CH('\n'), 'ws_newline');
  a.ifCmpI('ne', R_LA, CH('\r'), 'ws_loop');
  a.label('ws_newline').const_(R_WSDIR, CONTINUE_TOKEN).jmp('ws_loop');
  a.label('ws_semi').ifCmpI('eq', R_SEMIV, 0, 'ws_done');
  a.const_(R_WSDIR, STOP_TOKEN).advance();

  // if (ws_directive == CONTINUE_PARSING_TOKEN_FOUND && lookahead == '/') {
  //   while (lexer->lookahead == '/') {
  //     any_comment = eat_comment(lexer, valid_symbols, false, &multiline_comment_result);
  //     if (any_comment == STOP_PARSING_TOKEN_FOUND) {
  //       if (!has_seen_single_comment) { mark_end; *symbol_result = multiline_comment_result; return STOP_PARSING_TOKEN_FOUND; }
  //     } else if (any_comment == STOP_PARSING_END_OF_FILE) return STOP_PARSING_END_OF_FILE;
  //     else if (any_comment == CONTINUE_PARSING_SLASH_CONSUMED) return CONTINUE_PARSING_SLASH_CONSUMED;
  //     ... (dead: see the header)
  //   }
  //   ... (dead)
  // }
  a.label('ws_done').ifCmpI('ne', R_WSDIR, CONTINUE_TOKEN, 'ws_cross');
  a.ifCmpI('ne', R_LA, CH('/'), 'ws_cross');
  a.const_(R_CMARK, 0).call('eat_comment');
  a.mov(R_WSDIR, R_CDIR);
  a.ifCmpI('ne', R_CDIR, STOP_TOKEN, 'ws_ret');
  a.markEnd().const_(R_WSRES, BLOCK_COMMENT);
  a.label('ws_ret').ret();

  // if (ws_directive == CONTINUE_PARSING_TOKEN_FOUND) {
  //   for each of '?', ':', '{', '&', '|', '^', '<', '>':
  //     if (it == lookahead) return CONTINUE_PARSING_NOTHING_FOUND;
  // }
  a.label('ws_cross').ifCmpI('ne', R_WSDIR, CONTINUE_TOKEN, 'ws_semi_result');
  for (const c of '?:{&|^<>') a.ifCmpI('eq', R_LA, CH(c), 'ws_nothing');

  // if (semi_is_valid && ws_directive != CONTINUE_PARSING_NOTHING_FOUND) {
  //   bool directive_is_valid = valid_symbols[DIRECTIVE_IF] || ... [DIRECTIVE_ENDIF];
  //   if (lookahead == '#' && directive_is_valid) return CONTINUE_PARSING_NOTHING_FOUND;
  //   *symbol_result = lookahead == ';' ? EXPLICIT_SEMI : IMPLICIT_SEMI;
  //   return ws_directive;
  // }
  // return CONTINUE_PARSING_NOTHING_FOUND;
  a.label('ws_semi_result').ifCmpI('eq', R_SEMIV, 0, 'ws_nothing');
  a.ifCmpI('eq', R_WSDIR, CONTINUE_NOTHING, 'ws_nothing');
  a.ifCmpI('ne', R_LA, CH('#'), 'ws_symbol');
  a.ifValid(DIRECTIVE_IF, 'ws_nothing').ifValid(DIRECTIVE_ELSEIF, 'ws_nothing');
  a.ifValid(DIRECTIVE_ELSE, 'ws_nothing').ifValid(DIRECTIVE_ENDIF, 'ws_nothing');
  a.label('ws_symbol').const_(R_WSRES, IMPLICIT_SEMI);
  a.ifCmpI('ne', R_LA, CH(';'), 'ws_ret');
  a.const_(R_WSRES, EXPLICIT_SEMI).ret();
  a.label('ws_nothing').const_(R_WSDIR, CONTINUE_NOTHING).ret();

  // --------------------------------------------------------------- eat_comment
  // In: R_CMARK. Out: R_CDIR; the symbol is always BLOCK_COMMENT.
  //
  // if (lexer->lookahead != '/') return CONTINUE_PARSING_NOTHING_FOUND;
  // advance(lexer);
  // if (lexer->lookahead != '*') return CONTINUE_PARSING_SLASH_CONSUMED;
  // advance(lexer);
  a.label('eat_comment').const_(R_CDIR, CONTINUE_NOTHING);
  a.ifNChar(CH('/'), 'ec_ret');
  a.advance().const_(R_CDIR, CONTINUE_SLASH);
  a.ifNChar(CH('*'), 'ec_ret');
  a.advance().const_(R_STAR, 0).const_(R_DEPTH, 1);

  // for (;;) switch (lexer->lookahead) {
  //   case '\0': return STOP_PARSING_END_OF_FILE;
  //   case '*': advance(lexer); after_star = true; break;
  //   case '/':
  //     if (after_star) {
  //       advance(lexer); after_star = false; nesting_depth--;
  //       if (nesting_depth == 0) { if (mark_end) mark_end; *symbol_result = BLOCK_COMMENT; return STOP_PARSING_TOKEN_FOUND; }
  //     } else {
  //       advance(lexer); after_star = false;
  //       if (lexer->lookahead == '*') { nesting_depth++; advance(lexer); }
  //     }
  //     break;
  //   default: advance(lexer); after_star = false; break;
  // }
  a.label('ec_loop').ifNChar(0, 'ec_star');
  a.const_(R_CDIR, STOP_EOF).ret();
  a.label('ec_star').ifNChar(CH('*'), 'ec_slash');
  a.advance().const_(R_STAR, 1).jmp('ec_loop');
  a.label('ec_slash').ifNChar(CH('/'), 'ec_other');
  a.ifCmpI('eq', R_STAR, 0, 'ec_open');
  a.advance().const_(R_STAR, 0).alui('sub', R_DEPTH, 1);
  a.ifCmpI('ne', R_DEPTH, 0, 'ec_loop');
  a.ifCmpI('eq', R_CMARK, 0, 'ec_found');
  a.markEnd();
  a.label('ec_found').const_(R_CDIR, STOP_TOKEN).ret();
  a.label('ec_open').advance().const_(R_STAR, 0);
  a.ifNChar(CH('*'), 'ec_loop');
  a.alui('add', R_DEPTH, 1).advance().jmp('ec_loop');
  a.label('ec_other').advance().const_(R_STAR, 0).jmp('ec_loop');
  a.label('ec_ret').ret();

  // ------------------------------------------------------------- eat_operators
  // In: R_ME, R_IMM, R_PRIOR. Out: R_T (saw an operator) and R_OPSYM.
  //
  // int32_t first_char = prior_char ? prior_char : lexer->lookahead;
  // bool possible_custom_operator = valid_symbols[CUSTOM_OPERATOR] &&
  //   is_legal_custom_operator(0, first_char, first_char);
  a.label('eat_operators').mov(R_FIRST, R_PRIOR);
  a.ifCmpI('ne', R_PRIOR, 0, 'op_first');
  a.lookahead(R_FIRST);
  a.label('op_first').const_(R_PCUST, 0);
  a.ifNValid(CUSTOM_OPERATOR, 'op_collect');
  a.const_(R_LI, 0).mov(R_CUR, R_FIRST).call('legal').mov(R_PCUST, R_LEGAL);

  // collect_fixed_operator_candidates(first_char, valid_symbols, possible_operators)
  a.label('op_collect').const_(R_CANDS, 0);
  const cand = (c, valid, op) => {
    const skip = `op_c_${op}`;
    a.ifCmpI('ne', R_FIRST, CH(c), skip);
    for (let i = 0; i < valid.length; i++) {
      if (i + 1 < valid.length) a.ifValid(valid[i], `${skip}_set`);
      else a.ifNValid(valid[i], skip);
    }
    a.label(`${skip}_set`).alui('or', R_CANDS, 1 << op);
    a.label(skip);
  };
  cand('-', [ARROW_OPERATOR], 0);
  cand('-', [MINUS_THEN_WS], 8);
  cand('.', [DOT_OPERATOR], 1);
  cand('&', [CONJUNCTION_OPERATOR], 2);
  cand('|', [DISJUNCTION_OPERATOR], 3);
  cand('?', [NIL_COALESCING_OPERATOR, DOUBLE_OPTIONAL], 4);
  cand('=', [EQUAL_SIGN], 5);
  cand('=', [EQ_EQ], 6);
  cand('+', [PLUS_THEN_WS], 7);
  cand('!', [BANG], 9);
  cand('t', [THROWS_KEYWORD], 10);
  cand('r', [RETHROWS_KEYWORD], 11);
  cand('d', [DEFAULT_KEYWORD], 12);
  cand('w', [WHERE_KEYWORD], 13);
  cand('e', [ELSE_KEYWORD], 14);
  cand('c', [CATCH_KEYWORD], 15);
  cand('a', [AS_KEYWORD], 16);
  cand('a', [AS_QUEST], 17);
  cand('a', [AS_BANG], 18);
  cand('a', [ASYNC_KEYWORD], 19);

  // if (possible_operator_count == 0 && !possible_custom_operator) return false;
  a.const_(R_T, 0);
  a.ifCmpI('ne', R_CANDS, 0, 'op_count');
  a.ifCmpI('eq', R_PCUST, 0, 'op_ret');
  a.label('op_count').const_(R_NCAND, 0).const_(R_I, 0);
  a.label('op_count_loop').ifCmpI('ge', R_I, OP_COUNT, 'op_reserved_init');
  a.const_(R_T, 1).alu('shl', R_T, R_I).alu('and', R_T, R_CANDS);
  a.ifCmpI('eq', R_T, 0, 'op_count_next');
  a.alui('add', R_NCAND, 1);
  a.label('op_count_next').alui('add', R_I, 1).jmp('op_count_loop');

  // if (possible_custom_operator)
  //   for each op_idx: reserved_operators[op_idx] = RESERVED_OPS[op_idx][0] == first_char;
  a.label('op_reserved_init').const_(R_RALIVE, 0).const_(R_RTWO, 0);
  a.ifCmpI('eq', R_PCUST, 0, 'op_loop_init');
  a.const_(R_I, 0);
  a.label('op_ri_loop').ifCmpI('ge', R_I, RESERVED_OPS.length, 'op_loop_init');
  a.mov(R_C, R_I).alui('shl', R_C, 2).map(M_RES, R_C, R_C);
  a.ifCmp('ne', R_C, R_FIRST, 'op_ri_next');
  a.const_(R_T, 1).alu('shl', R_T, R_I).alu('or', R_RALIVE, R_T);
  a.label('op_ri_next').alui('add', R_I, 1).jmp('op_ri_loop');

  // int32_t last_examined_char = first_char;
  // int32_t str_idx = prior_char ? 1 : 0;
  // int32_t full_match = -1;
  a.label('op_loop_init').mov(R_LAST, R_FIRST).const_(R_SIDX, 0).const_(R_FULL, -1);
  a.ifCmpI('eq', R_PRIOR, 0, 'op_loop');
  a.const_(R_SIDX, 1);

  // while (true) {
  //   for each candidate op_idx {
  //     if (OPERATORS[op_idx][str_idx] == '\0') {
  //       switch (lexer->lookahead) {
  //       case '/': case '=': ... case '~':
  //         if (illegal_terminators == OPERATOR_SYMBOLS) break;
  //       case '.':
  //         if (illegal_terminators == OPERATOR_OR_DOT) break;
  //       default:
  //         if (iswalnum(lexer->lookahead) && illegal_terminators == ALPHANUMERIC) break;
  //         if (!iswspace(lexer->lookahead) && illegal_terminators == NON_WHITESPACE) break;
  //         full_match = op_idx;
  //         if (mark_end) lexer->mark_end(lexer);
  //       }
  //       remove the candidate; continue;
  //     }
  //     if (OPERATORS[op_idx][str_idx] != lexer->lookahead) { remove the candidate; continue; }
  //   }
  a.label('op_loop').const_(R_I, 0);
  a.label('op_cand').ifCmpI('ge', R_I, OP_COUNT, 'op_reserved');
  a.const_(R_T, 1).alu('shl', R_T, R_I);
  a.mov(R_T2, R_CANDS).alu('and', R_T2, R_T);
  a.ifCmpI('eq', R_T2, 0, 'op_cand_next');
  a.mov(R_C, R_I).alui('shl', R_C, 4).alu('add', R_C, R_SIDX).map(M_OPS, R_C, R_C);
  a.ifCmpI('eq', R_C, 0, 'op_term');
  a.lookahead(R_LA).ifCmp('eq', R_C, R_LA, 'op_cand_next');
  a.jmp('op_cand_drop');
  a.label('op_term').mov(R_C, R_I).map(M_ILL, R_C, R_C);
  a.ifNClass(C_OPCHAR, 'op_term_dot');
  a.ifCmpI('eq', R_C, OPERATOR_SYMBOLS, 'op_cand_drop');
  a.jmp('op_term_dotcase');
  a.label('op_term_dot').ifNChar(CH('.'), 'op_term_default');
  a.label('op_term_dotcase').ifCmpI('eq', R_C, OPERATOR_OR_DOT, 'op_cand_drop');
  a.label('op_term_default').ifNClass(C_ALNUM, 'op_term_ws');
  a.ifCmpI('eq', R_C, ALPHANUMERIC, 'op_cand_drop');
  a.label('op_term_ws').ifClass(C_SPACE, 'op_term_match');
  a.ifCmpI('eq', R_C, NON_WHITESPACE, 'op_cand_drop');
  a.label('op_term_match').mov(R_FULL, R_I);
  a.ifCmpI('eq', R_ME, 0, 'op_cand_drop');
  a.markEnd();
  a.label('op_cand_drop').alu('xor', R_CANDS, R_T).alui('sub', R_NCAND, 1);
  a.label('op_cand_next').alui('add', R_I, 1).jmp('op_cand');

  //   if (possible_custom_operator) {
  //     for each op_idx with reserved_operators[op_idx] != 0 {
  //       if (RESERVED_OPS[op_idx][str_idx] == '\0') { reserved_operators[op_idx] = 0; continue; }
  //       if (RESERVED_OPS[op_idx][str_idx] != lexer->lookahead) { reserved_operators[op_idx] = 0; continue; }
  //       if (RESERVED_OPS[op_idx][str_idx + 1] == '\0') { reserved_operators[op_idx] = 2; continue; }
  //     }
  //   }
  a.label('op_reserved').ifCmpI('eq', R_PCUST, 0, 'op_legal');
  a.const_(R_I, 0);
  a.label('op_res').ifCmpI('ge', R_I, RESERVED_OPS.length, 'op_legal');
  a.const_(R_T, 1).alu('shl', R_T, R_I);
  a.mov(R_T2, R_RALIVE).alu('and', R_T2, R_T);
  a.ifCmpI('eq', R_T2, 0, 'op_res_next');
  a.mov(R_C, R_I).alui('shl', R_C, 2).alu('add', R_C, R_SIDX).map(M_RES, R_C, R_C);
  a.ifCmpI('eq', R_C, 0, 'op_res_zero');
  a.lookahead(R_LA).ifCmp('ne', R_C, R_LA, 'op_res_zero');
  a.mov(R_C, R_I).alui('shl', R_C, 2).alu('add', R_C, R_SIDX).alui('add', R_C, 1).map(M_RES, R_C, R_C);
  a.ifCmpI('ne', R_C, 0, 'op_res_next');
  a.alu('or', R_RTWO, R_T).jmp('op_res_next');
  a.label('op_res_zero').alu('xor', R_RALIVE, R_T);
  a.mov(R_T2, R_T).alui('xor', R_T2, -1).alu('and', R_RTWO, R_T2);
  a.label('op_res_next').alui('add', R_I, 1).jmp('op_res');

  //   possible_custom_operator = possible_custom_operator &&
  //     is_legal_custom_operator(str_idx, first_char, lexer->lookahead);
  a.label('op_legal').ifCmpI('eq', R_PCUST, 0, 'op_enc');
  a.mov(R_LI, R_SIDX).lookahead(R_CUR).call('legal').mov(R_PCUST, R_LEGAL);

  //   uint32_t encountered_ops = possible_operator_count;
  //   if (encountered_ops == 0) {
  //     if (!possible_custom_operator) break;
  //     else if (mark_end && full_match == -1) lexer->mark_end(lexer);
  //   }
  a.label('op_enc').mov(R_ENC, R_NCAND);
  a.ifCmpI('ne', R_ENC, 0, 'op_advance');
  a.ifCmpI('eq', R_PCUST, 0, 'op_after');
  a.ifCmpI('eq', R_ME, 0, 'op_advance');
  a.ifCmpI('ne', R_FULL, -1, 'op_advance');
  a.markEnd();

  //   last_examined_char = lexer->lookahead;
  //   lexer->advance(lexer, false);
  //   str_idx += 1;
  //   if (encountered_ops == 0 && !is_legal_custom_operator(str_idx, first_char, lexer->lookahead)) break;
  // }
  a.label('op_advance').lookahead(R_LAST).advance().alui('add', R_SIDX, 1);
  a.ifCmpI('ne', R_ENC, 0, 'op_loop');
  a.mov(R_LI, R_SIDX).lookahead(R_CUR).call('legal');
  a.ifCmpI('ne', R_LEGAL, 0, 'op_loop');

  // if (full_match != -1) {
  //   if (OP_SYMBOL_SUPPRESSOR[full_match] names a valid symbol) return false;
  //   enum TokenType matched_symbol = OP_SYMBOLS[full_match];
  //   if (matched_symbol == NIL_COALESCING_OPERATOR && valid_symbols[DOUBLE_OPTIONAL]) {
  //     if (!token_is_immediate && !valid_symbols[NIL_COALESCING_OPERATOR]) return false;
  //     matched_symbol = token_is_immediate ? DOUBLE_OPTIONAL : NIL_COALESCING_OPERATOR;
  //   }
  //   *symbol_result = matched_symbol;
  //   return true;
  // }
  // BANG's suppressor is FAKE_TRY_BANG, the only nonzero entry.
  a.label('op_after').const_(R_T, 0);
  a.ifCmpI('eq', R_FULL, -1, 'op_custom');
  a.ifCmpI('ne', R_FULL, OP_BANG, 'op_symbol');
  a.ifValid(FAKE_TRY_BANG, 'op_ret');
  a.label('op_symbol').mov(R_OPSYM, R_FULL).map(M_SYM, R_OPSYM, R_OPSYM);
  a.ifCmpI('ne', R_OPSYM, NIL_COALESCING_OPERATOR, 'op_true');
  a.ifNValid(DOUBLE_OPTIONAL, 'op_true');
  a.ifCmpI('ne', R_IMM, 0, 'op_double');
  a.ifNValid(NIL_COALESCING_OPERATOR, 'op_ret');
  a.jmp('op_true');
  a.label('op_double').const_(R_OPSYM, DOUBLE_OPTIONAL).jmp('op_true');

  // if (possible_custom_operator && !any_reserved_ops(reserved_operators)) {
  //   if ((last_examined_char != '<' || iswspace(lexer->lookahead)) && mark_end) lexer->mark_end(lexer);
  //   *symbol_result = CUSTOM_OPERATOR;
  //   return true;
  // }
  // return false;
  a.label('op_custom').ifCmpI('eq', R_PCUST, 0, 'op_ret');
  a.ifCmpI('ne', R_RTWO, 0, 'op_ret');
  a.ifCmpI('ne', R_LAST, CH('<'), 'op_custom_mark');
  a.ifNClass(C_SPACE, 'op_custom_sym');
  a.label('op_custom_mark').ifCmpI('eq', R_ME, 0, 'op_custom_sym');
  a.markEnd();
  a.label('op_custom_sym').const_(R_OPSYM, CUSTOM_OPERATOR);
  a.label('op_true').const_(R_T, 1);
  a.label('op_ret').ret();

  // -------------------------------------------------- is_legal_custom_operator
  // In: R_LI (char_idx), R_FIRST, R_CUR. Out: R_LEGAL.
  //
  // switch (cur_char) {
  //   case '=': case '-': case '+': case '!': case '%': case '<': case '>':
  //   case '&': case '|': case '^': case '?': case '~': return true;
  //   case '.': return is_first_char || first_char == '.';
  //   case '*': case '/': return char_idx != 1 || first_char != '/';
  //   default: the Unicode ranges return true; the combining marks return
  //     !is_first_char; anything else false.
  // }
  a.label('legal').const_(R_LEGAL, 1);
  a.ifClassR(C_LEGAL, R_CUR, 'legal_ret');
  a.ifCmpI('ne', R_CUR, CH('.'), 'legal_star');
  a.ifCmpI('eq', R_LI, 0, 'legal_ret');
  a.ifCmpI('eq', R_FIRST, CH('.'), 'legal_ret');
  a.jmp('legal_false');
  a.label('legal_star').ifCmpI('eq', R_CUR, CH('*'), 'legal_slash');
  a.ifCmpI('ne', R_CUR, CH('/'), 'legal_head');
  a.label('legal_slash').ifCmpI('ne', R_LI, 1, 'legal_ret');
  a.ifCmpI('ne', R_FIRST, CH('/'), 'legal_ret');
  a.jmp('legal_false');
  a.label('legal_head').ifClassR(C_OPHEAD, R_CUR, 'legal_ret');
  a.ifNClassR(C_OPCOMB, R_CUR, 'legal_false');
  a.ifCmpI('ne', R_LI, 0, 'legal_ret');
  a.label('legal_false').const_(R_LEGAL, 0);
  a.label('legal_ret').ret();

  return {
    entry: 0,
    regPersist: 1 << R_HASH,
    stacks: [],
    stackInit: [],
    classes: [
      ctype.space,
      ctype.alnum,
      chars('/=-+!*%<>&|^?~'),
      chars('=-+!%<>&|^?~'),
      OPHEAD,
      OPCOMB,
    ],
    maps: [
      stringTable(OPERATORS.map(([s]) => s), 16),
      stringTable(RESERVED_OPS, 4),
      stringTable(DIRECTIVES, 8),
      pointMap(OPERATORS.map(([, ill], i) => [i, ill])),
      pointMap(OPERATORS.map(([, , sym], i) => [i, sym])),
    ],
    strings: [],
    validSets: [],
    jumpTable: [],
    code: a.build(),
  };
}

module.exports = { build };
