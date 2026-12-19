// tree-sitter-bash 0.25.1's scanner, hand-compiled to scanner-VM bytecode. The
// upstream C appears beside its instruction sequences.
//
// State. last_glob_paren_depth is a persistent register. The heredoc array is
// two persistent stacks:
//
//   stack 0  one packed header per heredoc, oldest at the bottom:
//              bit 0      is_raw
//              bit 1      started
//              bit 2      allows_indent
//              bits 3-31  delimiter.size
//   stack 1  the delimiters' bytes, oldest heredoc first, so the top of the
//            stack is the end of the newest delimiter
//
// A delimiter is an Array(char) that advance_word fills by array_push of the
// lookahead, so each code point is truncated to its low byte, and then ends
// it with a pushed '\0'. The port stores the same sign-extended bytes,
// including that terminator. scan_heredoc_end_identifier matches lookahead
// against `(int32_t)delimiter[size]`, so a byte >= 0x80 never matches, and
// then strcmp()s the matched prefix against the delimiter. Matching stops at
// the delimiter's first zero byte (lookahead 0 ends the loop first), so the
// strcmp is equal exactly when the byte after the matched prefix is zero;
// the port tests that.
//
// ext_was_in_double_quote and ext_saw_outside_quote are serialized but never
// written by the scanner, so they are always 0 and the port drops them.
// current_leading_word is rebuilt on every use and is not state.
//
// Upstream behaviour the VM cannot hold, none of it reachable from the corpus:
//
//   - deserialize() of an empty buffer calls reset(), which clears every
//     heredoc's flags and delimiter but keeps the array's size, and leaves
//     last_glob_paren_depth as it was. The VM's empty state has no heredocs
//     and R_GLOB 0.
//   - deserialize() overwrites the first heredoc_count entries and never
//     shrinks the array, so a state with fewer heredocs than the scanner last
//     held keeps the extras. The VM's state is exactly the serialized one.
//     This one is reachable: when error recovery abandons a lex that pushed
//     a heredoc (`echo ${x` then `cat <<EOF` on the next line), the parser
//     restores a zero-heredoc state and upstream's next serialize still
//     writes the abandoned heredoc. The port drops it, which is what the
//     restored state says. The fixtures avoid a `<<` inside a recovery.
//   - serialize() returns 0 (an empty state, so the reset() above) once the
//     state reaches the 1024-byte buffer: 4 bytes, then 7 per heredoc plus
//     its delimiter, terminator included. The VM's limits differ in both
//     directions. Its stacks hold 256 entries, so it traps (the scan fails)
//     once the open delimiters, terminators included, pass 256 bytes: one
//     heredoc with a 256-byte delimiter parses natively and errors here.
//     And 114 one-letter heredocs on one line (`cat <<a | cat <<a | ...`,
//     4 + 114 * 9 = 1030 bytes) make native reset while the port keeps all
//     114 in about 460 bytes of VM state: native errors and the web parser
//     does not. 113 agree (checked 2026-11-30, native against web).
//   - The stored bytes are sign-extended, which is x86-64's signed char; an
//     unsigned-char build would close `<<ÉTÉ` on `ÉTÉ`'s low bytes, where
//     this port (and the recorded native scanner) never matches a byte
//     >= 0x80.
//   - scan()'s brace_start path tests `isdigit(lookahead)` on a code point. For
//     one above 255 that indexes past glibc's ctype table, which is
//     undefined; the port answers 0-9 only, as iswdigit does. `{1..٣}` parses
//     the same both ways on the oracle host.
//
// Unsigned counters (the regex and extglob depths) are only compared with
// zero, so the port keeps them as i32 and tests "!= 0" where upstream wrote
// "> 0" on a uint32_t, which a decrement past zero wraps.
'use strict';
const fs = require('fs');
const path = require('path');
const { Asm } = require('../../spike/scanner-vm/asm.js');

const CTYPE = path.join(__dirname, '..', 'ctype', 'wctype.utf8.json');

// enum TokenType
const HEREDOC_START = 0;
const SIMPLE_HEREDOC_BODY = 1;
const HEREDOC_BODY_BEGINNING = 2;
const HEREDOC_CONTENT = 3;
const HEREDOC_END = 4;
const FILE_DESCRIPTOR = 5;
const EMPTY_VALUE = 6;
const CONCAT = 7;
const VARIABLE_NAME = 8;
const TEST_OPERATOR = 9;
const REGEX = 10;
const REGEX_NO_SLASH = 11;
const REGEX_NO_SPACE = 12;
const EXPANSION_WORD = 13;
const EXTGLOB_PATTERN = 14;
const BARE_DOLLAR = 15;
const BRACE_START = 16;
const IMMEDIATE_DOUBLE_HASH = 17;
const EXTERNAL_EXPANSION_SYM_HASH = 18;
const EXTERNAL_EXPANSION_SYM_BANG = 19;
const EXTERNAL_EXPANSION_SYM_EQUAL = 20;
const CLOSING_BRACE = 21;
const CLOSING_BRACKET = 22;
const HEREDOC_ARROW = 23;
const HEREDOC_ARROW_DASH = 24;
const NEWLINE = 25;
const OPENING_PAREN = 26;
const ESAC = 27;
const ERROR_RECOVERY = 28;

// Heredoc header bits.
const H_RAW = 1;
const H_STARTED = 2;
const H_INDENT = 4;
const H_SHIFT = 3;

// Class table slots.
const C_SPACE = 0;                        // iswspace
const C_ALPHA = 1;                        // iswalpha
const C_ALNUM = 2;                        // iswalnum
const C_DIGIT = 3;                        // iswdigit and isdigit: both 0-9
const C_CONCAT_STOP = 4;                  // the concat guard's fixed characters
const C_EXTGLOB_HEAD = 5;                 // ? * + @ ! - ) \ . [
const C_EXTGLOB_BODY = 6;                 // ( " [ ? / \ _ *

// Stacks.
const S_HDR = 0;                          // persistent: heredoc headers
const S_DELIM = 1;                        // persistent: delimiter bytes, flat

// Registers. R_GLOB persists; the rest are locals.
const R_GLOB = 0;                         // last_glob_paren_depth (uint8_t)
const R_T = 1;                            // scratch
const R_NH = 2;                           // heredocs.size
const R_HDR = 3;                          // array_back(heredocs)'s header
const R_DLEN = 4;                         // its delimiter.size
const R_I = 5;                            // index
const R_END = 6;                          // one past an index range
const R_C = 7;                            // a delimiter byte
const R_LA = 8;                           // lookahead
const R_OK = 9;                           // a helper's bool result
const R_MID = 10;                         // scan_heredoc_content: middle_type
const R_ENDT = 11;                        // ... end_type
const R_DID = 12;                         // ... did_advance
const R_SYM = 13;                         // a pending lexer->result_symbol
const R_Q = 14;                           // advance_word: quote
const R_EMPTY = 15;                       // ... empty
const R_A1 = 16;                          // advanced_once
const R_NUM = 17;                         // is_number
const R_DONE = 18;                        // State.done
const R_ESC = 19;                         // regex: last_was_escape
const R_SQ = 20;                          // regex: in_single_quote
const R_FOUND = 21;                       // regex: found_non_alnumdollarunderdash
const R_PAREN = 22;                       // State.paren_depth
const R_BRACKET = 23;                     // State.bracket_depth
const R_BRACE = 24;                       // State.brace_depth
const R_SPACE = 25;                       // was_space
const R_NONALPHA = 26;                    // extglob: was_non_alpha
const R_SAW = 27;                         // extglob: saw_non_alphadot
const R_ASP = 28;                         // expansion_word: advance_once_space
const R_ERR = 29;                         // in_error_recovery(valid_symbols)

const CH = (c) => c.codePointAt(0);

function chars(s) {
  const out = [];
  for (const c of [...new Set([...s].map(CH))].sort((x, y) => x - y)) {
    if (out.length && out[out.length - 1] + 1 === c) out[out.length - 1] = c;
    else out.push(c, c);
  }
  return out;
}

function build() {
  const ctype = JSON.parse(fs.readFileSync(CTYPE, 'utf8')).classes;
  const a = new Asm();
  let n = 0;
  const fresh = (p) => `${p}_${n++}`;

  // Branch to `t` when the lookahead is any of `s`.
  const ifAny = (s, t) => { for (const c of s) a.ifChar(CH(c), t); return a; };
  // Branch to `t` when the register holds any of `s`.
  // Skip or advance while iswspace(lookahead).
  const whileSpace = (op) => {
    const top = fresh('ws'), out = fresh('ws_out');
    a.label(top).ifNClass(C_SPACE, out);
    a[op]().jmp(top);
    a.label(out);
  };
  // `return cond` where cond is "lookahead is space or eof", emitting `sym`.
  const emitIfSpaceOrEof = (sym) => {
    const yes = fresh('yes');
    a.ifClass(C_SPACE, yes).ifEof(yes).fail();
    a.label(yes).emit(sym);
  };

  a.label('entry');
  a.const_(R_ERR, 0).ifNValid(ERROR_RECOVERY, 'load').const_(R_ERR, 1);
  a.label('load').call('load_top');

  // ------------------------------------------------------------------ CONCAT
  // if (valid_symbols[CONCAT] && !in_error_recovery(valid_symbols)) {
  //   if (!(lookahead == 0 || iswspace(lookahead) || lookahead is one of > < ) ( ; & | ||
  //         (lookahead == '}' && valid_symbols[CLOSING_BRACE]) ||
  //         (lookahead == ']' && valid_symbols[CLOSING_BRACKET]))) {
  //     lexer->result_symbol = CONCAT;
  //     if (lookahead == '`') {
  //       mark_end; advance;
  //       while (lookahead != '`' && !eof) advance;
  //       if (eof) return false;
  //       if (lookahead == '`') advance;
  //       return iswspace(lookahead) || eof;
  //     }
  //     if (lookahead == '\\') {
  //       mark_end; advance;
  //       if (lookahead == '"' || lookahead == '\'' || lookahead == '\\') return true;
  //       if (eof) return false;
  //     } else return true;
  //   }
  //   if (iswspace(lookahead) && valid_symbols[CLOSING_BRACE] && !valid_symbols[EXPANSION_WORD]) {
  //     lexer->result_symbol = CONCAT; return true;
  //   }
  // }
  a.ifNValid(CONCAT, 'idh').ifCmpI('ne', R_ERR, 0, 'idh');
  a.ifChar(0, 'concat_space').ifClass(C_SPACE, 'concat_space').ifClass(C_CONCAT_STOP, 'concat_space');
  a.ifNChar(CH('}'), 'concat_bracket').ifValid(CLOSING_BRACE, 'concat_space');
  a.label('concat_bracket').ifNChar(CH(']'), 'concat_yes').ifValid(CLOSING_BRACKET, 'concat_space');
  a.label('concat_yes').ifNChar(CH('`'), 'concat_backslash');
  a.markEnd().advance();
  a.label('concat_tick').ifChar(CH('`'), 'concat_tick_done').ifEof('fail');
  a.advance().jmp('concat_tick');
  a.label('concat_tick_done').advance();
  emitIfSpaceOrEof(CONCAT);
  a.label('concat_backslash').ifNChar(CH('\\'), 'emit_concat');
  a.markEnd().advance();
  ifAny('"\'\\', 'emit_concat');
  a.ifEof('fail');
  a.label('concat_space').ifNClass(C_SPACE, 'idh');
  a.ifNValid(CLOSING_BRACE, 'idh').ifValid(EXPANSION_WORD, 'idh');
  a.label('emit_concat').emit(CONCAT);

  // ---------------------------------------------------- IMMEDIATE_DOUBLE_HASH
  // if (valid_symbols[IMMEDIATE_DOUBLE_HASH] && !in_error_recovery(valid_symbols)) {
  //   if (lookahead == '#') {
  //     mark_end; advance;
  //     if (lookahead == '#') {
  //       advance;
  //       if (lookahead != '}') { result = IMMEDIATE_DOUBLE_HASH; mark_end; return true; }
  //     }
  //   }
  // }
  a.label('idh').ifNValid(IMMEDIATE_DOUBLE_HASH, 'eesh').ifCmpI('ne', R_ERR, 0, 'eesh');
  a.ifNChar(CH('#'), 'eesh');
  a.markEnd().advance().ifNChar(CH('#'), 'eesh');
  a.advance().ifChar(CH('}'), 'eesh');
  a.markEnd().emit(IMMEDIATE_DOUBLE_HASH);

  // ---------------------------------------------- EXTERNAL_EXPANSION_SYM_HASH
  // if (valid_symbols[EXTERNAL_EXPANSION_SYM_HASH] && !in_error_recovery(valid_symbols)) {
  //   if (lookahead == '#' || lookahead == '=' || lookahead == '!') {
  //     result = '#' ? SYM_HASH : '!' ? SYM_BANG : SYM_EQUAL;
  //     advance; mark_end;
  //     while (lookahead is # = !) advance;
  //     while (iswspace(lookahead)) skip;
  //     return lookahead == '}';
  //   }
  // }
  a.label('eesh').ifNValid(EXTERNAL_EXPANSION_SYM_HASH, 'empty').ifCmpI('ne', R_ERR, 0, 'empty');
  a.const_(R_SYM, EXTERNAL_EXPANSION_SYM_HASH).ifChar(CH('#'), 'eesh_go');
  a.const_(R_SYM, EXTERNAL_EXPANSION_SYM_BANG).ifChar(CH('!'), 'eesh_go');
  a.const_(R_SYM, EXTERNAL_EXPANSION_SYM_EQUAL).ifChar(CH('='), 'eesh_go');
  a.jmp('empty');
  a.label('eesh_go').advance().markEnd();
  a.label('eesh_run');
  ifAny('#=!', 'eesh_more');
  a.jmp('eesh_ws');
  a.label('eesh_more').advance().jmp('eesh_run');
  a.label('eesh_ws');
  whileSpace('skip');
  a.ifNChar(CH('}'), 'fail').emitR(R_SYM);

  // ------------------------------------------------------------- EMPTY_VALUE
  // if (valid_symbols[EMPTY_VALUE]) {
  //   if (iswspace(lookahead) || eof || lookahead == ';' || lookahead == '&') {
  //     result = EMPTY_VALUE; return true;
  //   }
  // }
  a.label('empty').ifNValid(EMPTY_VALUE, 'hbb');
  a.ifClass(C_SPACE, 'emit_empty').ifEof('emit_empty');
  a.ifChar(CH(';'), 'emit_empty').ifNChar(CH('&'), 'hbb');
  a.label('emit_empty').emit(EMPTY_VALUE);

  // ------------------------------------------------------------ heredoc arms
  // if ((valid_symbols[HEREDOC_BODY_BEGINNING] || valid_symbols[SIMPLE_HEREDOC_BODY]) &&
  //     heredocs.size > 0 && !array_back(heredocs)->started && !in_error_recovery)
  //   return scan_heredoc_content(scanner, lexer, HEREDOC_BODY_BEGINNING, SIMPLE_HEREDOC_BODY);
  a.label('hbb').ifValid(HEREDOC_BODY_BEGINNING, 'hbb_go').ifNValid(SIMPLE_HEREDOC_BODY, 'hend');
  a.label('hbb_go').ifCmpI('eq', R_NH, 0, 'hend');
  a.mov(R_T, R_HDR).alui('and', R_T, H_STARTED).ifCmpI('ne', R_T, 0, 'hend');
  a.ifCmpI('ne', R_ERR, 0, 'hend');
  a.const_(R_MID, HEREDOC_BODY_BEGINNING).const_(R_ENDT, SIMPLE_HEREDOC_BODY).jmp('content');

  // if (valid_symbols[HEREDOC_END] && heredocs.size > 0) {
  //   if (scan_heredoc_end_identifier(array_back(heredocs), lexer)) {
  //     array_pop(heredocs); result = HEREDOC_END; return true;
  //   }
  // }
  a.label('hend').ifNValid(HEREDOC_END, 'hcontent').ifCmpI('eq', R_NH, 0, 'hcontent');
  a.call('end_ident').ifCmpI('eq', R_OK, 0, 'hcontent');
  a.call('pop_heredoc').emit(HEREDOC_END);

  // if (valid_symbols[HEREDOC_CONTENT] && heredocs.size > 0 && array_back(heredocs)->started &&
  //     !in_error_recovery)
  //   return scan_heredoc_content(scanner, lexer, HEREDOC_CONTENT, HEREDOC_END);
  a.label('hcontent').ifNValid(HEREDOC_CONTENT, 'hstart').ifCmpI('eq', R_NH, 0, 'hstart');
  a.mov(R_T, R_HDR).alui('and', R_T, H_STARTED).ifCmpI('eq', R_T, 0, 'hstart');
  a.ifCmpI('ne', R_ERR, 0, 'hstart');
  a.const_(R_MID, HEREDOC_CONTENT).const_(R_ENDT, HEREDOC_END).jmp('content');

  // if (valid_symbols[HEREDOC_START] && !in_error_recovery && heredocs.size > 0)
  //   return scan_heredoc_start(array_back(heredocs), lexer);
  //
  // scan_heredoc_start:
  //   while (iswspace(lookahead)) skip;
  //   result = HEREDOC_START;
  //   heredoc->is_raw = lookahead == '\'' || lookahead == '"' || lookahead == '\\';
  //   if (!advance_word(lexer, &heredoc->delimiter)) { reset_string(&heredoc->delimiter); return false; }
  //   return true;
  // A false return discards the state, so the reset is not transcribed.
  a.label('hstart').ifNValid(HEREDOC_START, 'testop').ifCmpI('ne', R_ERR, 0, 'testop');
  a.ifCmpI('eq', R_NH, 0, 'testop');
  whileSpace('skip');
  a.alui('and', R_HDR, ~H_RAW);
  a.ifChar(CH('\''), 'hstart_raw').ifChar(CH('"'), 'hstart_raw').ifNChar(CH('\\'), 'hstart_word');
  a.label('hstart_raw').alui('or', R_HDR, H_RAW);

  // advance_word(lexer, &heredoc->delimiter):
  //   bool empty = true; int32_t quote = 0;
  //   if (lookahead == '\'' || lookahead == '"') { quote = lookahead; advance; }
  //   while (lookahead && !(quote ? lookahead == quote || lookahead == '\r' || lookahead == '\n'
  //                               : iswspace(lookahead))) {
  //     if (lookahead == '\\') { advance; if (!lookahead) return false; }
  //     empty = false; array_push(unquoted_word, lookahead); advance;
  //   }
  //   array_push(unquoted_word, '\0');
  //   if (quote && lookahead == quote) advance;
  //   return !empty;
  a.label('hstart_word').const_(R_EMPTY, 1).const_(R_Q, 0);
  a.ifChar(CH('\''), 'aw_quote').ifNChar(CH('"'), 'aw_loop');
  a.label('aw_quote').lookahead(R_Q).advance();
  a.label('aw_loop').ifChar(0, 'aw_done').lookahead(R_LA);
  a.ifCmpI('eq', R_Q, 0, 'aw_unquoted');
  a.ifCmp('eq', R_LA, R_Q, 'aw_done');
  a.ifCmpI('eq', R_LA, CH('\r'), 'aw_done').ifCmpI('eq', R_LA, CH('\n'), 'aw_done');
  a.jmp('aw_char');
  a.label('aw_unquoted').ifClass(C_SPACE, 'aw_done');
  a.label('aw_char').ifNChar(CH('\\'), 'aw_push');
  a.advance().ifChar(0, 'fail');
  a.label('aw_push').const_(R_EMPTY, 0).lookahead(R_C).call('push_byte');
  a.advance().jmp('aw_loop');
  a.label('aw_done').const_(R_C, 0).call('push_byte');
  a.ifCmpI('eq', R_Q, 0, 'aw_ret').lookahead(R_LA).ifCmp('ne', R_LA, R_Q, 'aw_ret');
  a.advance();
  a.label('aw_ret').ifCmpI('ne', R_EMPTY, 0, 'fail');
  a.settop(S_HDR, R_HDR).emit(HEREDOC_START);

  // ----------------------------------------------------------- TEST_OPERATOR
  // if (valid_symbols[TEST_OPERATOR] && !valid_symbols[EXPANSION_WORD]) {
  //   while (iswspace(lookahead) && lookahead != '\n') skip;
  //   if (lookahead == '\\') {
  //     if (valid_symbols[EXTGLOB_PATTERN]) goto extglob_pattern;
  //     if (valid_symbols[REGEX_NO_SPACE]) goto regex;
  //     skip;
  //     if (eof) return false;
  //     if (lookahead == '\r') { skip; if (lookahead == '\n') skip; }
  //     else if (lookahead == '\n') skip;
  //     else return false;
  //     while (iswspace(lookahead)) skip;
  //   }
  //   if (lookahead == '\n' && !valid_symbols[NEWLINE]) { skip; while (iswspace(lookahead)) skip; }
  a.label('testop').ifNValid(TEST_OPERATOR, 'varname').ifValid(EXPANSION_WORD, 'varname');
  a.label('to_ws').ifNClass(C_SPACE, 'to_ws_done').ifChar(CH('\n'), 'to_ws_done');
  a.skip().jmp('to_ws');
  a.label('to_ws_done').ifNChar(CH('\\'), 'to_nl');
  a.ifValid(EXTGLOB_PATTERN, 'extglob').ifValid(REGEX_NO_SPACE, 'regex');
  a.skip().ifEof('fail');
  a.ifNChar(CH('\r'), 'to_bs_nl');
  a.skip().ifNChar(CH('\n'), 'to_bs_ws');
  a.skip().jmp('to_bs_ws');
  a.label('to_bs_nl').ifNChar(CH('\n'), 'fail');
  a.skip();
  a.label('to_bs_ws');
  whileSpace('skip');
  a.label('to_nl').ifNChar(CH('\n'), 'to_dash').ifValid(NEWLINE, 'to_dash');
  a.skip();
  whileSpace('skip');

  //   if (lookahead == '-') {
  //     advance;
  //     bool advanced_once = false;
  //     while (iswalpha(lookahead)) { advanced_once = true; advance; }
  //     if (iswspace(lookahead) && advanced_once) {
  //       mark_end; advance;
  //       if (lookahead == '}' && valid_symbols[CLOSING_BRACE]) {
  //         if (valid_symbols[EXPANSION_WORD]) { ... }   -- false in this block
  //         return false;
  //       }
  //       result = TEST_OPERATOR; return true;
  //     }
  //     if (iswspace(lookahead) && valid_symbols[EXTGLOB_PATTERN]) { result = EXTGLOB_PATTERN; return true; }
  //   }
  //   if (valid_symbols[BARE_DOLLAR] && !in_error_recovery && scan_bare_dollar(lexer)) return true;
  // }
  a.label('to_dash').ifNChar(CH('-'), 'to_dollar');
  a.advance().const_(R_A1, 0);
  a.label('to_alpha').ifNClass(C_ALPHA, 'to_alpha_done');
  a.const_(R_A1, 1).advance().jmp('to_alpha');
  a.label('to_alpha_done').ifNClass(C_SPACE, 'to_dollar');
  a.ifCmpI('eq', R_A1, 0, 'to_extglob');
  a.markEnd().advance();
  a.ifNChar(CH('}'), 'emit_testop').ifValid(CLOSING_BRACE, 'fail');
  a.label('emit_testop').emit(TEST_OPERATOR);
  a.label('to_extglob').ifNValid(EXTGLOB_PATTERN, 'to_dollar').emit(EXTGLOB_PATTERN);
  a.label('to_dollar').ifNValid(BARE_DOLLAR, 'varname').ifCmpI('ne', R_ERR, 0, 'varname');
  a.call('bare_dollar').ifCmpI('ne', R_OK, 0, 'emit_bare_dollar');

  // ----------------------------------------------------------- VARIABLE_NAME
  // if ((valid_symbols[VARIABLE_NAME] || valid_symbols[FILE_DESCRIPTOR] || valid_symbols[HEREDOC_ARROW]) &&
  //     !valid_symbols[REGEX_NO_SLASH] && !in_error_recovery) {
  //   for (;;) {
  //     if ((lookahead is ' ' '\t' '\r' || (lookahead == '\n' && !valid_symbols[NEWLINE])) &&
  //         !valid_symbols[EXPANSION_WORD]) skip;
  //     else if (lookahead == '\\') {
  //       skip;
  //       if (eof) { mark_end; result = VARIABLE_NAME; return true; }
  //       if (lookahead == '\r') skip;
  //       if (lookahead == '\n') skip;
  //       else { if (lookahead == '\\' && valid_symbols[EXPANSION_WORD]) goto expansion_word; return false; }
  //     } else break;
  //   }
  a.label('varname').ifValid(VARIABLE_NAME, 'vn_go').ifValid(FILE_DESCRIPTOR, 'vn_go');
  a.ifNValid(HEREDOC_ARROW, 'bare');
  a.label('vn_go').ifValid(REGEX_NO_SLASH, 'bare').ifCmpI('ne', R_ERR, 0, 'bare');
  a.label('vn_ws').ifValid(EXPANSION_WORD, 'vn_bs');
  ifAny(' \t\r', 'vn_ws_skip');
  a.ifNChar(CH('\n'), 'vn_bs').ifValid(NEWLINE, 'vn_bs');
  a.label('vn_ws_skip').skip().jmp('vn_ws');
  a.label('vn_bs').ifNChar(CH('\\'), 'vn_special');
  a.skip().ifNEof('vn_bs_cr');
  a.markEnd().emit(VARIABLE_NAME);
  a.label('vn_bs_cr').ifNChar(CH('\r'), 'vn_bs_nl').skip();
  a.label('vn_bs_nl').ifNChar(CH('\n'), 'vn_bs_other');
  a.skip().jmp('vn_ws');
  a.label('vn_bs_other').ifNChar(CH('\\'), 'fail').ifValid(EXPANSION_WORD, 'expword').fail();

  //   if (!valid_symbols[EXPANSION_WORD] && lookahead is * @ ? - 0 _) {
  //     mark_end; advance;
  //     if (lookahead is = [ : - % # /) return false;
  //     if (valid_symbols[EXTGLOB_PATTERN] && iswspace(lookahead)) { mark_end; result = EXTGLOB_PATTERN; return true; }
  //   }
  a.label('vn_special').ifValid(EXPANSION_WORD, 'vn_arrow');
  ifAny('*@?-0_', 'vn_special_go');
  a.jmp('vn_arrow');
  a.label('vn_special_go').markEnd().advance();
  ifAny('=[:-%#/', 'fail');
  a.ifNValid(EXTGLOB_PATTERN, 'vn_arrow').ifNClass(C_SPACE, 'vn_arrow');
  a.markEnd().emit(EXTGLOB_PATTERN);

  //   if (valid_symbols[HEREDOC_ARROW] && lookahead == '<') {
  //     advance;
  //     if (lookahead == '<') {
  //       advance;
  //       if (lookahead == '-') { advance; push a heredoc with allows_indent; result = HEREDOC_ARROW_DASH; }
  //       else if (lookahead == '<' || lookahead == '=') return false;
  //       else { push a heredoc; result = HEREDOC_ARROW; }
  //       return true;
  //     }
  //     return false;
  //   }
  a.label('vn_arrow').ifNValid(HEREDOC_ARROW, 'vn_word').ifNChar(CH('<'), 'vn_word');
  a.advance().ifNChar(CH('<'), 'fail');
  a.advance().ifNChar(CH('-'), 'vn_arrow_plain');
  a.advance().const_(R_T, H_INDENT).push(S_HDR, R_T).emit(HEREDOC_ARROW_DASH);
  a.label('vn_arrow_plain').ifChar(CH('<'), 'fail').ifChar(CH('='), 'fail');
  a.const_(R_T, 0).push(S_HDR, R_T).emit(HEREDOC_ARROW);

  //   bool is_number = true;
  //   if (iswdigit(lookahead)) advance;
  //   else if (iswalpha(lookahead) || lookahead == '_') { is_number = false; advance; }
  //   else {
  //     if (lookahead == '{') goto brace_start;
  //     if (valid_symbols[EXPANSION_WORD]) goto expansion_word;
  //     if (valid_symbols[EXTGLOB_PATTERN]) goto extglob_pattern;
  //     return false;
  //   }
  //   for (;;) { digit: advance; alpha or '_': is_number = false, advance; else break; }
  a.label('vn_word').const_(R_NUM, 1);
  a.ifClass(C_DIGIT, 'vn_word_adv');
  a.ifClass(C_ALPHA, 'vn_word_alpha').ifChar(CH('_'), 'vn_word_alpha');
  a.ifChar(CH('{'), 'brace');
  a.ifValid(EXPANSION_WORD, 'expword').ifValid(EXTGLOB_PATTERN, 'extglob').fail();
  a.label('vn_word_alpha').const_(R_NUM, 0);
  a.label('vn_word_adv').advance();
  a.label('vn_word_loop').ifClass(C_DIGIT, 'vn_word_adv');
  a.ifClass(C_ALPHA, 'vn_word_alpha').ifChar(CH('_'), 'vn_word_alpha');

  //   if (is_number && valid_symbols[FILE_DESCRIPTOR] && (lookahead == '>' || lookahead == '<')) {
  //     result = FILE_DESCRIPTOR; return true;
  //   }
  a.ifCmpI('eq', R_NUM, 0, 'vn_name').ifNValid(FILE_DESCRIPTOR, 'vn_name');
  a.ifChar(CH('>'), 'emit_fd').ifNChar(CH('<'), 'vn_name');
  a.label('emit_fd').emit(FILE_DESCRIPTOR);

  //   if (valid_symbols[VARIABLE_NAME]) {
  //     if (lookahead == '+') {
  //       mark_end; advance;
  //       if (lookahead == '=' || lookahead == ':' || valid_symbols[CLOSING_BRACE]) { result = VARIABLE_NAME; return true; }
  //       return false;
  //     }
  //     if (lookahead == '/') return false;
  //     if (lookahead == '=' || lookahead == '[' ||
  //         (lookahead == ':' && !valid_symbols[CLOSING_BRACE] && !valid_symbols[OPENING_PAREN]) ||
  //         lookahead == '%' || (lookahead == '#' && !is_number) || lookahead == '@' ||
  //         (lookahead == '-' && valid_symbols[CLOSING_BRACE])) {
  //       mark_end; result = VARIABLE_NAME; return true;
  //     }
  //     if (lookahead == '?') { mark_end; advance; result = VARIABLE_NAME; return iswalpha(lookahead); }
  //   }
  //   return false;
  // }
  a.label('vn_name').ifNValid(VARIABLE_NAME, 'fail');
  a.ifNChar(CH('+'), 'vn_slash');
  a.markEnd().advance();
  a.ifChar(CH('='), 'emit_vn').ifChar(CH(':'), 'emit_vn').ifValid(CLOSING_BRACE, 'emit_vn').fail();
  a.label('vn_slash').ifChar(CH('/'), 'fail');
  a.ifChar(CH('='), 'vn_mark').ifChar(CH('['), 'vn_mark');
  a.ifNChar(CH(':'), 'vn_pct');
  a.ifValid(CLOSING_BRACE, 'vn_pct').ifNValid(OPENING_PAREN, 'vn_mark');
  a.label('vn_pct').ifChar(CH('%'), 'vn_mark');
  a.ifNChar(CH('#'), 'vn_at').ifCmpI('eq', R_NUM, 0, 'vn_mark');
  a.label('vn_at').ifChar(CH('@'), 'vn_mark');
  a.ifNChar(CH('-'), 'vn_quest').ifValid(CLOSING_BRACE, 'vn_mark');
  a.label('vn_quest').ifNChar(CH('?'), 'fail');
  a.markEnd().advance().ifNClass(C_ALPHA, 'fail').emit(VARIABLE_NAME);
  a.label('vn_mark').markEnd();
  a.label('emit_vn').emit(VARIABLE_NAME);

  // if (valid_symbols[BARE_DOLLAR] && !in_error_recovery && scan_bare_dollar(lexer)) return true;
  a.label('bare').ifNValid(BARE_DOLLAR, 'regex').ifCmpI('ne', R_ERR, 0, 'regex');
  a.call('bare_dollar').ifCmpI('eq', R_OK, 0, 'regex');
  a.label('emit_bare_dollar').emit(BARE_DOLLAR);

  // ------------------------------------------------------------------- regex
  // regex:
  // if ((valid_symbols[REGEX] || valid_symbols[REGEX_NO_SLASH] || valid_symbols[REGEX_NO_SPACE]) &&
  //     !in_error_recovery) {
  //   if (valid_symbols[REGEX] || valid_symbols[REGEX_NO_SPACE]) while (iswspace(lookahead)) skip;
  //   if ((lookahead != '"' && lookahead != '\'') ||
  //       ((lookahead == '$' || lookahead == '\'') && valid_symbols[REGEX_NO_SLASH]) ||
  //       (lookahead == '\'' && valid_symbols[REGEX_NO_SPACE])) {
  //     if (lookahead == '$' && valid_symbols[REGEX_NO_SLASH]) {
  //       mark_end; advance; if (lookahead == '(') return false;
  //     }
  //     mark_end;
  //     State state = {false, false, false, false, false, 0, 0, 0};
  a.label('regex').ifValid(REGEX, 'rx_go').ifValid(REGEX_NO_SLASH, 'rx_go');
  a.ifNValid(REGEX_NO_SPACE, 'extglob');
  a.label('rx_go').ifCmpI('ne', R_ERR, 0, 'extglob');
  a.ifValid(REGEX, 'rx_ws').ifNValid(REGEX_NO_SPACE, 'rx_cond');
  a.label('rx_ws');
  whileSpace('skip');
  a.label('rx_cond').ifChar(CH('"'), 'extglob');
  a.ifNChar(CH('\''), 'rx_dollar');
  a.ifValid(REGEX_NO_SLASH, 'rx_dollar').ifNValid(REGEX_NO_SPACE, 'extglob');
  a.label('rx_dollar').ifNChar(CH('$'), 'rx_start').ifNValid(REGEX_NO_SLASH, 'rx_start');
  a.markEnd().advance().ifChar(CH('('), 'fail');
  a.label('rx_start').markEnd();
  a.const_(R_DONE, 0).const_(R_A1, 0).const_(R_FOUND, 0).const_(R_ESC, 0).const_(R_SQ, 0);
  a.const_(R_PAREN, 0).const_(R_BRACKET, 0).const_(R_BRACE, 0);

  //     while (!state.done) {
  //       if (state.in_single_quote) {
  //         if (lookahead == '\'') { state.in_single_quote = false; advance; mark_end; }
  //       }
  //       switch (lookahead) {
  //         case '\\': state.last_was_escape = true; break;
  //         case '\0': return false;
  //         case '(': paren_depth++; last_was_escape = false; break;
  //         case '[': bracket_depth++; last_was_escape = false; break;
  //         case '{': if (!last_was_escape) brace_depth++; last_was_escape = false; break;
  //         case ')': if (paren_depth == 0) done = true; paren_depth--; last_was_escape = false; break;
  //         case ']': ... bracket_depth ...
  //         case '}': ... brace_depth ...
  //         case '\'': in_single_quote = !in_single_quote; advance; advanced_once = true;
  //                    last_was_escape = false; continue;
  //         default: last_was_escape = false; break;
  //       }
  a.label('rx_loop').ifCmpI('ne', R_DONE, 0, 'rx_result');
  a.ifCmpI('eq', R_SQ, 0, 'rx_switch').ifNChar(CH('\''), 'rx_switch');
  a.const_(R_SQ, 0).advance().markEnd();
  a.label('rx_switch').ifNChar(CH('\\'), 'rx_nul');
  a.const_(R_ESC, 1).jmp('rx_step');
  a.label('rx_nul').ifChar(0, 'fail');
  a.ifNChar(CH('('), 'rx_lbracket').alui('add', R_PAREN, 1).jmp('rx_noesc');
  a.label('rx_lbracket').ifNChar(CH('['), 'rx_lbrace').alui('add', R_BRACKET, 1).jmp('rx_noesc');
  a.label('rx_lbrace').ifNChar(CH('{'), 'rx_rparen');
  a.ifCmpI('ne', R_ESC, 0, 'rx_noesc').alui('add', R_BRACE, 1).jmp('rx_noesc');
  const close = (c, r, next) => {
    a.ifNChar(CH(c), next);
    const dec = fresh('rx_dec');
    a.ifCmpI('ne', r, 0, dec).const_(R_DONE, 1);
    a.label(dec).alui('sub', r, 1).jmp('rx_noesc');
  };
  a.label('rx_rparen'); close(')', R_PAREN, 'rx_rbracket');
  a.label('rx_rbracket'); close(']', R_BRACKET, 'rx_rbrace');
  a.label('rx_rbrace'); close('}', R_BRACE, 'rx_squote');
  a.label('rx_squote').ifNChar(CH('\''), 'rx_noesc');
  a.alui('xor', R_SQ, 1).advance().const_(R_A1, 1).const_(R_ESC, 0).jmp('rx_loop');
  a.label('rx_noesc').const_(R_ESC, 0);

  //       if (!state.done) {
  //         if (valid_symbols[REGEX]) {
  //           bool was_space = !in_single_quote && iswspace(lookahead);
  //           advance; advanced_once = true;
  //           if (!was_space || paren_depth > 0) mark_end;
  //         } else if (valid_symbols[REGEX_NO_SLASH]) {
  //           if (lookahead == '/') { mark_end; result = REGEX_NO_SLASH; return advanced_once; }
  //           if (lookahead == '\\') {
  //             advance; advanced_once = true;
  //             if (!eof && lookahead != '[' && lookahead != '/') { advance; mark_end; }
  //           } else {
  //             bool was_space = !in_single_quote && iswspace(lookahead);
  //             advance; advanced_once = true;
  //             if (!was_space) mark_end;
  //           }
  //         } else if (valid_symbols[REGEX_NO_SPACE]) { ... }
  //       }
  //     }
  a.label('rx_step').ifCmpI('ne', R_DONE, 0, 'rx_loop');
  a.call('was_space_sq');
  a.ifNValid(REGEX, 'rx_noslash');
  a.advance().const_(R_A1, 1);
  a.ifCmpI('eq', R_SPACE, 0, 'rx_mark').ifCmpI('eq', R_PAREN, 0, 'rx_loop');
  a.label('rx_mark').markEnd().jmp('rx_loop');
  a.label('rx_noslash').ifNValid(REGEX_NO_SLASH, 'rx_nospace');
  a.ifNChar(CH('/'), 'rx_ns_bs');
  a.markEnd().ifCmpI('eq', R_A1, 0, 'fail').emit(REGEX_NO_SLASH);
  a.label('rx_ns_bs').ifNChar(CH('\\'), 'rx_ns_other');
  a.advance().const_(R_A1, 1);
  a.ifEof('rx_loop').ifChar(CH('['), 'rx_loop').ifChar(CH('/'), 'rx_loop');
  a.advance().markEnd().jmp('rx_loop');
  a.label('rx_ns_other').advance().const_(R_A1, 1);
  a.ifCmpI('ne', R_SPACE, 0, 'rx_loop').markEnd().jmp('rx_loop');

  //         else if (valid_symbols[REGEX_NO_SPACE]) {
  //           if (lookahead == '\\') {
  //             found_non_alnumdollarunderdash = true; advance; if (!eof) advance;
  //           } else if (lookahead == '$') {
  //             mark_end; advance;
  //             if (lookahead == '(') return false;
  //             if (iswspace(lookahead)) { result = REGEX_NO_SPACE; mark_end; return true; }
  //           } else {
  //             bool was_space = !in_single_quote && iswspace(lookahead);
  //             if (was_space && paren_depth == 0) { mark_end; result = REGEX_NO_SPACE; return found; }
  //             if (!iswalnum(lookahead) && lookahead != '$' && lookahead != '-' && lookahead != '_') found = true;
  //             advance;
  //           }
  //         }
  a.label('rx_nospace').ifNValid(REGEX_NO_SPACE, 'rx_loop');
  a.ifNChar(CH('\\'), 'rx_sp_dollar');
  a.const_(R_FOUND, 1).advance().ifEof('rx_loop');
  a.advance().jmp('rx_loop');
  a.label('rx_sp_dollar').ifNChar(CH('$'), 'rx_sp_other');
  a.markEnd().advance().ifChar(CH('('), 'fail');
  a.ifNClass(C_SPACE, 'rx_loop');
  a.markEnd().emit(REGEX_NO_SPACE);
  a.label('rx_sp_other').ifCmpI('eq', R_SPACE, 0, 'rx_sp_found');
  a.ifCmpI('ne', R_PAREN, 0, 'rx_sp_found');
  a.markEnd().ifCmpI('eq', R_FOUND, 0, 'fail').emit(REGEX_NO_SPACE);
  a.label('rx_sp_found').ifClass(C_ALNUM, 'rx_sp_adv');
  ifAny('$-_', 'rx_sp_adv');
  a.const_(R_FOUND, 1);
  a.label('rx_sp_adv').advance().jmp('rx_loop');

  //     result = valid_symbols[REGEX_NO_SLASH] ? REGEX_NO_SLASH
  //            : valid_symbols[REGEX_NO_SPACE] ? REGEX_NO_SPACE : REGEX;
  //     if (valid_symbols[REGEX] && !state.advanced_once) return false;
  //     return true;
  a.label('rx_result').ifValid(REGEX_NO_SLASH, 'rx_emit_ns');
  a.ifValid(REGEX_NO_SPACE, 'rx_emit_nsp');
  a.ifCmpI('eq', R_A1, 0, 'fail').emit(REGEX);
  a.label('rx_emit_ns').ifNValid(REGEX, 'rx_emit_ns_go').ifCmpI('eq', R_A1, 0, 'fail');
  a.label('rx_emit_ns_go').emit(REGEX_NO_SLASH);
  a.label('rx_emit_nsp').ifNValid(REGEX, 'rx_emit_nsp_go').ifCmpI('eq', R_A1, 0, 'fail');
  a.label('rx_emit_nsp_go').emit(REGEX_NO_SPACE);

  // ----------------------------------------------------------------- extglob
  // extglob_pattern:
  // if (valid_symbols[EXTGLOB_PATTERN] && !in_error_recovery) {
  //   while (iswspace(lookahead)) skip;
  //   if (lookahead is ? * + @ ! - ) \ . [ || iswalpha(lookahead)) {
  //     if (lookahead == '\\') {
  //       advance;
  //       if ((iswspace(lookahead) || lookahead == '"') && lookahead != '\r' && lookahead != '\n') advance;
  //       else return false;
  //     }
  //     if (lookahead == ')' && last_glob_paren_depth == 0) {
  //       mark_end; advance; if (iswspace(lookahead)) return false;
  //     }
  //     mark_end;
  //     bool was_non_alpha = !iswalpha(lookahead);
  a.label('extglob').ifNValid(EXTGLOB_PATTERN, 'expword').ifCmpI('ne', R_ERR, 0, 'expword');
  whileSpace('skip');
  a.ifClass(C_EXTGLOB_HEAD, 'eg_go').ifClass(C_ALPHA, 'eg_go');
  a.const_(R_GLOB, 0).fail();
  a.label('eg_go').ifNChar(CH('\\'), 'eg_close');
  a.advance().ifChar(CH('\r'), 'fail').ifChar(CH('\n'), 'fail');
  a.ifClass(C_SPACE, 'eg_bs_adv').ifNChar(CH('"'), 'fail');
  a.label('eg_bs_adv').advance();
  a.label('eg_close').ifNChar(CH(')'), 'eg_mark').ifCmpI('ne', R_GLOB, 0, 'eg_mark');
  a.markEnd().advance().ifClass(C_SPACE, 'fail');
  a.label('eg_mark').markEnd();
  a.const_(R_NONALPHA, 1).ifNClass(C_ALPHA, 'eg_esac');
  a.const_(R_NONALPHA, 0);

  //     if (lookahead != '[') {
  //       if (lookahead == 'e') {         // no esac
  //         mark_end; advance;
  //         if 's' advance, if 'a' advance, if 'c' advance, if (iswspace) return false;
  //       } else advance;
  //     }
  a.label('eg_esac').ifChar(CH('['), 'eg_dash');
  a.ifNChar(CH('e'), 'eg_adv1');
  a.markEnd().advance().ifNChar(CH('s'), 'eg_dash');
  a.advance().ifNChar(CH('a'), 'eg_dash');
  a.advance().ifNChar(CH('c'), 'eg_dash');
  a.advance().ifClass(C_SPACE, 'fail').jmp('eg_dash');
  a.label('eg_adv1').advance();

  //     if (lookahead == '-') {           // -\w is just a word
  //       mark_end; advance;
  //       while (iswalnum(lookahead)) advance;
  //       if (lookahead == ')' || lookahead == '\\' || lookahead == '.') return false;
  //       mark_end;
  //     }
  a.label('eg_dash').ifNChar(CH('-'), 'eg_case');
  a.markEnd().advance();
  a.label('eg_dash_alnum').ifNClass(C_ALNUM, 'eg_dash_done');
  a.advance().jmp('eg_dash_alnum');
  a.label('eg_dash_done');
  ifAny(')\\.', 'fail');
  a.markEnd();

  //     if (lookahead == ')' && last_glob_paren_depth == 0) {   // case item -) or *)
  //       mark_end; advance;
  //       if (iswspace(lookahead)) { result = EXTGLOB_PATTERN; return was_non_alpha; }
  //     }
  //     if (iswspace(lookahead)) { mark_end; result = EXTGLOB_PATTERN; last_glob_paren_depth = 0; return true; }
  //     if (lookahead == '$') {
  //       mark_end; advance;
  //       if (lookahead == '{' || lookahead == '(') { result = EXTGLOB_PATTERN; return true; }
  //     }
  //     if (lookahead == '|') { mark_end; advance; result = EXTGLOB_PATTERN; return true; }
  //     if (!iswalnum(lookahead) && lookahead is none of ( " [ ? / \ _ *) return false;
  a.label('eg_case').ifNChar(CH(')'), 'eg_space').ifCmpI('ne', R_GLOB, 0, 'eg_space');
  a.markEnd().advance().ifNClass(C_SPACE, 'eg_space');
  a.ifCmpI('eq', R_NONALPHA, 0, 'fail').emit(EXTGLOB_PATTERN);
  a.label('eg_space').ifNClass(C_SPACE, 'eg_dollar');
  a.markEnd().const_(R_GLOB, 0).emit(EXTGLOB_PATTERN);
  a.label('eg_dollar').ifNChar(CH('$'), 'eg_pipe');
  a.markEnd().advance();
  a.ifChar(CH('{'), 'emit_extglob').ifChar(CH('('), 'emit_extglob');
  a.label('eg_pipe').ifNChar(CH('|'), 'eg_body_check');
  a.markEnd().advance();
  a.label('emit_extglob').emit(EXTGLOB_PATTERN);
  a.label('eg_body_check').ifClass(C_ALNUM, 'eg_state').ifNClass(C_EXTGLOB_BODY, 'fail');

  //     State state = {false, was_non_alpha, last_glob_paren_depth, 0, 0};
  //     while (!state.done) {
  //       switch (lookahead) {
  //         case '\0': return false;
  //         case '(': paren_depth++; break;   case '[': bracket_depth++; break;
  //         case '{': brace_depth++; break;
  //         case ')': if (paren_depth == 0) done = true; paren_depth--; break;
  //         case ']': ... case '}': ...
  //       }
  //       if (lookahead == '|') {
  //         mark_end; advance;
  //         if (all three depths are 0) { result = EXTGLOB_PATTERN; return true; }
  //       }
  a.label('eg_state').const_(R_DONE, 0).mov(R_SAW, R_NONALPHA).mov(R_PAREN, R_GLOB);
  a.const_(R_BRACKET, 0).const_(R_BRACE, 0);
  a.label('eg_loop').ifCmpI('ne', R_DONE, 0, 'eg_end');
  a.ifChar(0, 'fail');
  a.ifNChar(CH('('), 'eg_lbracket').alui('add', R_PAREN, 1).jmp('eg_pipe2');
  a.label('eg_lbracket').ifNChar(CH('['), 'eg_lbrace').alui('add', R_BRACKET, 1).jmp('eg_pipe2');
  a.label('eg_lbrace').ifNChar(CH('{'), 'eg_rparen').alui('add', R_BRACE, 1).jmp('eg_pipe2');
  const egClose = (c, r, next) => {
    a.ifNChar(CH(c), next);
    const dec = fresh('eg_dec');
    a.ifCmpI('ne', r, 0, dec).const_(R_DONE, 1);
    a.label(dec).alui('sub', r, 1).jmp('eg_pipe2');
  };
  a.label('eg_rparen'); egClose(')', R_PAREN, 'eg_rbracket');
  a.label('eg_rbracket'); egClose(']', R_BRACKET, 'eg_rbrace');
  a.label('eg_rbrace'); egClose('}', R_BRACE, 'eg_pipe2');
  a.label('eg_pipe2').ifNChar(CH('|'), 'eg_step');
  a.markEnd().advance();
  a.ifCmpI('ne', R_PAREN, 0, 'eg_step').ifCmpI('ne', R_BRACKET, 0, 'eg_step');
  a.ifCmpI('ne', R_BRACE, 0, 'eg_step').emit(EXTGLOB_PATTERN);

  //       if (!state.done) {
  //         bool was_space = iswspace(lookahead);
  //         if (lookahead == '$') {
  //           mark_end; saw_non_alphadot = true;   ('$' is neither alpha, '.' nor '\\')
  //           advance;
  //           if (lookahead == '(' || lookahead == '{') {
  //             result = EXTGLOB_PATTERN; last_glob_paren_depth = paren_depth; return saw_non_alphadot;
  //           }
  //         }
  //         if (was_space) { mark_end; result = EXTGLOB_PATTERN; last_glob_paren_depth = 0; return saw; }
  //         if (lookahead == '"') { mark_end; result = EXTGLOB_PATTERN; last_glob_paren_depth = 0; return saw; }
  //         if (lookahead == '\\') {
  //           ('\\' never sets saw_non_alphadot)
  //           advance; if (iswspace(lookahead) || lookahead == '"') advance;
  //         } else {
  //           if (!iswalpha(lookahead) && lookahead != '.' && lookahead != '\\') saw = true;
  //           advance;
  //         }
  //         if (!was_space) mark_end;
  //       }
  //     }
  //     result = EXTGLOB_PATTERN; last_glob_paren_depth = 0; return saw_non_alphadot;
  //   }
  //   last_glob_paren_depth = 0;
  //   return false;
  // }
  a.label('eg_step').ifCmpI('ne', R_DONE, 0, 'eg_loop');
  a.const_(R_SPACE, 0).ifNClass(C_SPACE, 'eg_step_dollar').const_(R_SPACE, 1);
  a.label('eg_step_dollar').ifNChar(CH('$'), 'eg_step_space');
  a.markEnd().const_(R_SAW, 1).advance();
  a.ifChar(CH('('), 'eg_step_expand').ifNChar(CH('{'), 'eg_step_space');
  a.label('eg_step_expand').mov(R_GLOB, R_PAREN).alui('and', R_GLOB, 0xff).jmp('eg_return');
  a.label('eg_step_space').ifCmpI('ne', R_SPACE, 0, 'eg_step_stop');
  a.ifNChar(CH('"'), 'eg_step_bs');
  a.label('eg_step_stop').markEnd().const_(R_GLOB, 0).jmp('eg_return');
  a.label('eg_step_bs').ifNChar(CH('\\'), 'eg_step_other');
  a.advance().ifClass(C_SPACE, 'eg_step_bs_adv').ifNChar(CH('"'), 'eg_step_mark');
  a.label('eg_step_bs_adv').advance().jmp('eg_step_mark');
  a.label('eg_step_other').ifClass(C_ALPHA, 'eg_step_adv').ifChar(CH('.'), 'eg_step_adv');
  a.ifChar(CH('\\'), 'eg_step_adv');
  a.const_(R_SAW, 1);
  a.label('eg_step_adv').advance();
  a.label('eg_step_mark').ifCmpI('ne', R_SPACE, 0, 'eg_loop');
  a.markEnd().jmp('eg_loop');
  a.label('eg_end').const_(R_GLOB, 0);
  a.label('eg_return').ifCmpI('eq', R_SAW, 0, 'fail').emit(EXTGLOB_PATTERN);

  // ---------------------------------------------------------- EXPANSION_WORD
  // expansion_word:
  // if (valid_symbols[EXPANSION_WORD]) {
  //   bool advanced_once = false, advance_once_space = false;
  //   for (;;) {
  //     if (lookahead == '"') return false;
  //     if (lookahead == '$') {
  //       mark_end; advance;
  //       if (lookahead == '{' || '(' || '\'' || iswalnum(lookahead)) { result = EXPANSION_WORD; return advanced_once; }
  //       advanced_once = true;
  //     }
  //     if (lookahead == '}') { mark_end; result = EXPANSION_WORD; return advanced_once || advance_once_space; }
  //     if (lookahead == '(' && !(advanced_once || advance_once_space)) {
  //       mark_end; advance;
  //       while (lookahead != ')' && !eof) {
  //         if (lookahead == '$') {
  //           mark_end; advance;
  //           if (lookahead == '{' || '(' || '\'' || iswalnum(lookahead)) { result = EXPANSION_WORD; return advanced_once; }
  //           advanced_once = true;
  //         } else {
  //           advanced_once = advanced_once || !iswspace(lookahead);
  //           advance_once_space = advance_once_space || iswspace(lookahead);
  //           advance;
  //         }
  //       }
  //       mark_end;
  //       if (lookahead == ')') { advanced_once = true; advance; mark_end; if (lookahead == '}') return false; }
  //       else return false;
  //     }
  //     if (lookahead == '\'') return false;
  //     if (eof) return false;
  //     advanced_once = advanced_once || !iswspace(lookahead);
  //     advance_once_space = advance_once_space || iswspace(lookahead);
  //     advance;
  //   }
  // }
  a.label('expword').ifNValid(EXPANSION_WORD, 'brace');
  a.const_(R_A1, 0).const_(R_ASP, 0);
  a.label('ew_loop').ifChar(CH('"'), 'fail');
  a.ifNChar(CH('$'), 'ew_close');
  a.markEnd().advance();
  ifAny('{(\'', 'ew_emit_a1');
  a.ifClass(C_ALNUM, 'ew_emit_a1');
  a.const_(R_A1, 1);
  a.label('ew_close').ifNChar(CH('}'), 'ew_paren');
  a.markEnd().ifCmpI('ne', R_A1, 0, 'emit_expword').ifCmpI('ne', R_ASP, 0, 'emit_expword').fail();
  a.label('ew_paren').ifNChar(CH('('), 'ew_quote');
  a.ifCmpI('ne', R_A1, 0, 'ew_quote').ifCmpI('ne', R_ASP, 0, 'ew_quote');
  a.markEnd().advance();
  a.label('ew_inner').ifChar(CH(')'), 'ew_inner_done').ifEof('ew_inner_done');
  a.ifNChar(CH('$'), 'ew_inner_other');
  a.markEnd().advance();
  ifAny('{(\'', 'ew_emit_a1');
  a.ifClass(C_ALNUM, 'ew_emit_a1');
  a.const_(R_A1, 1).jmp('ew_inner');
  a.label('ew_inner_other').call('ew_track').advance().jmp('ew_inner');
  a.label('ew_inner_done').markEnd().ifNChar(CH(')'), 'fail');
  a.const_(R_A1, 1).advance().markEnd().ifChar(CH('}'), 'fail');
  a.label('ew_quote').ifChar(CH('\''), 'fail').ifEof('fail');
  a.call('ew_track').advance().jmp('ew_loop');
  a.label('ew_emit_a1').ifCmpI('eq', R_A1, 0, 'fail');
  a.label('emit_expword').emit(EXPANSION_WORD);

  // ------------------------------------------------------------- BRACE_START
  // brace_start:
  // if (valid_symbols[BRACE_START] && !in_error_recovery) {
  //   while (iswspace(lookahead)) skip;
  //   if (lookahead != '{') return false;
  //   advance; mark_end;
  //   while (isdigit(lookahead)) advance;
  //   if (lookahead != '.') return false; advance;
  //   if (lookahead != '.') return false; advance;
  //   while (isdigit(lookahead)) advance;
  //   if (lookahead != '}') return false;
  //   result = BRACE_START; return true;
  // }
  // return false;
  a.label('brace').ifNValid(BRACE_START, 'fail').ifCmpI('ne', R_ERR, 0, 'fail');
  whileSpace('skip');
  a.ifNChar(CH('{'), 'fail').advance().markEnd();
  a.label('bs_d1').ifNClass(C_DIGIT, 'bs_dots').advance().jmp('bs_d1');
  a.label('bs_dots').ifNChar(CH('.'), 'fail').advance().ifNChar(CH('.'), 'fail').advance();
  a.label('bs_d2').ifNClass(C_DIGIT, 'bs_close').advance().jmp('bs_d2');
  a.label('bs_close').ifNChar(CH('}'), 'fail').emit(BRACE_START);

  a.label('fail').fail();

  // ------------------------------------------------------ scan_heredoc_content
  // In: R_MID, R_ENDT, and R_HDR is array_back(heredocs). Halts.
  //
  // bool did_advance = false;
  // for (;;) switch (lookahead) {
  a.label('content').const_(R_DID, 0);
  a.label('hc_loop').ifNChar(0, 'hc_bs');

  //   case '\0':
  //     if (eof && did_advance) { reset_heredoc(heredoc); result = end_type; return true; }
  //     return false;
  a.ifNEof('fail').ifCmpI('eq', R_DID, 0, 'fail');
  a.call('reset_heredoc').emitR(R_ENDT);

  //   case '\\': did_advance = true; advance; advance; break;
  a.label('hc_bs').ifNChar(CH('\\'), 'hc_dollar');
  a.const_(R_DID, 1).advance().advance().jmp('hc_loop');

  //   case '$':
  //     if (heredoc->is_raw) { did_advance = true; advance; break; }
  //     if (did_advance) {
  //       mark_end; result = middle_type; heredoc->started = true; advance;
  //       if (iswalpha(lookahead) || lookahead == '{' || lookahead == '(') return true;
  //       break;
  //     }
  //     if (middle_type == HEREDOC_BODY_BEGINNING && get_column == 0) {
  //       result = middle_type; heredoc->started = true; return true;
  //     }
  //     return false;
  a.label('hc_dollar').ifNChar(CH('$'), 'hc_nl');
  a.mov(R_T, R_HDR).alui('and', R_T, H_RAW).ifCmpI('eq', R_T, 0, 'hc_dollar_cooked');
  a.const_(R_DID, 1).advance().jmp('hc_loop');
  a.label('hc_dollar_cooked').ifCmpI('eq', R_DID, 0, 'hc_dollar_first');
  a.markEnd().mov(R_SYM, R_MID).call('set_started').advance();
  a.ifClass(C_ALPHA, 'hc_emit_mid').ifChar(CH('{'), 'hc_emit_mid').ifChar(CH('('), 'hc_emit_mid');
  a.jmp('hc_loop');
  a.label('hc_dollar_first').ifCmpI('ne', R_MID, HEREDOC_BODY_BEGINNING, 'fail');
  a.getColumn(R_T).ifCmpI('ne', R_T, 0, 'fail');
  a.call('set_started');
  a.label('hc_emit_mid').emitR(R_MID);

  //   case '\n':
  //     if (!did_advance) skip; else advance;
  //     did_advance = true;
  //     if (heredoc->allows_indent) while (iswspace(lookahead)) advance;
  //     result = heredoc->started ? middle_type : end_type;
  //     mark_end;
  //     if (scan_heredoc_end_identifier(heredoc, lexer)) {
  //       if (result == HEREDOC_END) array_pop(heredocs);
  //       return true;
  //     }
  //     break;
  a.label('hc_nl').ifNChar(CH('\n'), 'hc_default');
  a.ifCmpI('ne', R_DID, 0, 'hc_nl_adv').skip().jmp('hc_nl_did');
  a.label('hc_nl_adv').advance();
  a.label('hc_nl_did').const_(R_DID, 1);
  a.mov(R_T, R_HDR).alui('and', R_T, H_INDENT).ifCmpI('eq', R_T, 0, 'hc_nl_sym');
  whileSpace('advance');
  a.label('hc_nl_sym').mov(R_SYM, R_ENDT);
  a.mov(R_T, R_HDR).alui('and', R_T, H_STARTED).ifCmpI('eq', R_T, 0, 'hc_nl_mark');
  a.mov(R_SYM, R_MID);
  a.label('hc_nl_mark').markEnd().call('end_ident');
  a.ifCmpI('eq', R_OK, 0, 'hc_loop');
  a.ifCmpI('ne', R_SYM, HEREDOC_END, 'hc_emit_sym');
  a.call('pop_heredoc');
  a.label('hc_emit_sym').emitR(R_SYM);

  //   default:
  //     if (get_column == 0) {
  //       while (iswspace(lookahead)) { if (did_advance) advance; else skip; }
  //       if (end_type != SIMPLE_HEREDOC_BODY) {
  //         result = middle_type;
  //         if (scan_heredoc_end_identifier(heredoc, lexer)) return true;
  //       }
  //       if (end_type == SIMPLE_HEREDOC_BODY) {
  //         result = end_type; mark_end;
  //         if (scan_heredoc_end_identifier(heredoc, lexer)) return true;
  //       }
  //     }
  //     did_advance = true; advance; break;
  // }
  a.label('hc_default').getColumn(R_T).ifCmpI('ne', R_T, 0, 'hc_default_adv');
  a.label('hc_col_ws').ifNClass(C_SPACE, 'hc_col_ws_done');
  a.ifCmpI('eq', R_DID, 0, 'hc_col_ws_skip');
  a.advance().jmp('hc_col_ws');
  a.label('hc_col_ws_skip').skip().jmp('hc_col_ws');
  a.label('hc_col_ws_done').ifCmpI('eq', R_ENDT, SIMPLE_HEREDOC_BODY, 'hc_col_simple');
  a.call('end_ident').ifCmpI('ne', R_OK, 0, 'hc_emit_mid');
  a.jmp('hc_default_adv');
  a.label('hc_col_simple').markEnd().call('end_ident');
  a.ifCmpI('eq', R_OK, 0, 'hc_default_adv');
  a.emitR(R_ENDT);
  a.label('hc_default_adv').const_(R_DID, 1).advance().jmp('hc_loop');

  // ------------------------------------------------------------- subroutines

  // R_NH = heredocs.size; R_HDR = array_back(heredocs)'s header when there is one.
  a.label('load_top').len(S_HDR, R_NH).const_(R_HDR, 0);
  a.ifCmpI('eq', R_NH, 0, 'load_top_ret');
  a.peek(S_HDR, R_HDR, 0);
  a.label('load_top_ret').ret();

  // array_push(&heredoc->delimiter, R_C): a char, sign-extended, onto the top
  // heredoc. Updates R_HDR, not the stack; the caller writes it back.
  a.label('push_byte').alui('and', R_C, 0xff).alui('shl', R_C, 24).alui('sar', R_C, 24);
  a.push(S_DELIM, R_C).alui('add', R_HDR, 1 << H_SHIFT).ret();

  // heredoc->started = true, on the stack and in R_HDR.
  a.label('set_started').alui('or', R_HDR, H_STARTED).settop(S_HDR, R_HDR).ret();

  // reset_heredoc(array_back(heredocs)): clear the flags and the delimiter.
  a.label('reset_heredoc').call('drop_delim').const_(R_HDR, 0).settop(S_HDR, R_HDR).ret();

  // array_pop(heredocs).
  a.label('pop_heredoc').call('drop_delim').pop(S_HDR, R_T).ret();

  a.label('drop_delim').mov(R_DLEN, R_HDR).alui('sar', R_DLEN, H_SHIFT);
  a.label('drop_delim_loop').ifCmpI('eq', R_DLEN, 0, 'drop_delim_ret');
  a.pop(S_DELIM, R_T).alui('sub', R_DLEN, 1).jmp('drop_delim_loop');
  a.label('drop_delim_ret').ret();

  // scan_heredoc_end_identifier(array_back(heredocs), lexer) -> R_OK.
  //   if (heredoc->delimiter.size > 0)
  //     while (lookahead != '\0' && lookahead != '\n' &&
  //            (int32_t)delimiter[size] == lookahead &&
  //            current_leading_word.size < delimiter.size) { push; advance; size++; }
  //   return delimiter.size == 0 ? false : strcmp(current_leading_word, delimiter) == 0;
  // The strcmp is "delimiter[size] == 0": see the header.
  a.label('end_ident').const_(R_OK, 0).mov(R_DLEN, R_HDR).alui('sar', R_DLEN, H_SHIFT);
  a.ifCmpI('eq', R_DLEN, 0, 'ei_ret');
  a.len(S_DELIM, R_END).mov(R_I, R_END).alu('sub', R_I, R_DLEN);
  a.label('ei_loop').ifChar(0, 'ei_done').ifChar(CH('\n'), 'ei_done');
  a.ifCmp('ge', R_I, R_END, 'ei_done');
  a.getidx(S_DELIM, R_C, R_I).lookahead(R_LA).ifCmp('ne', R_C, R_LA, 'ei_done');
  a.advance().alui('add', R_I, 1).jmp('ei_loop');
  a.label('ei_done').ifCmp('ge', R_I, R_END, 'ei_ret');
  a.getidx(S_DELIM, R_C, R_I).ifCmpI('ne', R_C, 0, 'ei_ret');
  a.const_(R_OK, 1);
  a.label('ei_ret').ret();

  // scan_bare_dollar(lexer) -> R_OK.
  //   while (iswspace(lookahead) && lookahead != '\n' && !eof) skip;
  //   if (lookahead == '$') {
  //     advance; result = BARE_DOLLAR; mark_end;
  //     return iswspace(lookahead) || eof || lookahead == '"';
  //   }
  //   return false;
  a.label('bare_dollar').const_(R_OK, 0);
  a.label('bd_ws').ifNClass(C_SPACE, 'bd_dollar').ifChar(CH('\n'), 'bd_dollar').ifEof('bd_dollar');
  a.skip().jmp('bd_ws');
  a.label('bd_dollar').ifNChar(CH('$'), 'bd_ret');
  a.advance().markEnd();
  a.ifClass(C_SPACE, 'bd_yes').ifEof('bd_yes').ifNChar(CH('"'), 'bd_ret');
  a.label('bd_yes').const_(R_OK, 1);
  a.label('bd_ret').ret();

  // R_SPACE = !state.in_single_quote && iswspace(lookahead)
  a.label('was_space_sq').const_(R_SPACE, 0).ifCmpI('ne', R_SQ, 0, 'wss_ret');
  a.ifNClass(C_SPACE, 'wss_ret').const_(R_SPACE, 1);
  a.label('wss_ret').ret();

  // advanced_once |= !iswspace(lookahead); advance_once_space |= iswspace(lookahead);
  a.label('ew_track').ifClass(C_SPACE, 'ew_track_space');
  a.const_(R_A1, 1).ret();
  a.label('ew_track_space').const_(R_ASP, 1).ret();

  return {
    entry: 0,
    regPersist: 1 << R_GLOB,
    stacks: [{ persist: true }, { persist: true }],
    stackInit: [],
    classes: [
      ctype.space,
      ctype.alpha,
      ctype.alnum,
      ctype.digit,
      chars('><)(;&|'),
      chars('?*+@!-)\\.['),
      chars('("[?/\\_*'),
    ],
    maps: [],
    strings: [],
    validSets: [],
    jumpTable: [],
    code: a.build(),
  };
}

module.exports = { build };
