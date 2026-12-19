// tree-sitter-php 0.25.2's scanner, hand-compiled to scanner-VM bytecode.
// Upstream is `php_only/src/scanner.c` (a 17-line forwarder) plus the
// `common/scanner.h` it includes. The C in the comments is that header.
//
// State is a stack of heredocs, not ruby's FIFO. `array_back` / `array_pop`
// are the top of the stack. Each heredoc is a bool and an `Array(int32_t)`:
//
//   stack 0  one packed header per open heredoc, oldest at the bottom:
//              bit 0      end_word_indentation_allowed
//              bits 1-31  word.size
//   stack 1  those words' codepoints, oldest heredoc first, so the top of
//            the stack is the end of the newest word
//   stack 2  (transient) the word currently being scanned
//
// `end_word_indentation_allowed` is restored by deserialize and written by
// serialize, and this scanner never sets it true (`heredoc_new` and
// `reset_heredoc` both store false). The bit stays so a header with it set
// does not collapse onto one with it clear. The corpus only ever writes 0.
//
// `has_leading_whitespace` is the other field on `Scanner`. deserialize
// forces it false, scan() forces it false before anything reads it, and
// serialize does not write it. Nothing ever sets it true. A persistent
// register for it would make the port strictly finer than upstream and
// split states the bijection exists to catch. It is not stored.
//
// The word is `int32_t`, and `is_valid_name_char` is true for every
// codepoint >= 0x80, so the 32-byte buffer (which masks to 0xff) cannot
// hold it. Same shape as html's tag names, without the truncation.
//
// Two bounds, both the same ones html and ruby already carry. The stacks
// hold 256 entries; a word past that traps. Upstream's serialize returns 0
// once the buffer would pass 1024 bytes, and the VM instead drops from the
// top of its deepest stack. The longest state in the recorded traces is
// the four-character nowdoc delimiter.
//
// `case '-'` falls through into `case '['` when `is_after_variable` is
// false. There is no `break` between them. The transcription below jumps
// to the `'['` arm; it does not "fix" the fallthrough.
'use strict';
const fs = require('fs');
const path = require('path');
const { Asm } = require('../../spike/scanner-vm/asm.js');

const CTYPE = path.join(__dirname, '..', 'ctype', 'wctype.utf8.json');

// scanner.h's `enum TokenType`, in order.
const AUTOMATIC_SEMICOLON = 0;
const ENCAPSED_STRING_CHARS = 1;
const ENCAPSED_STRING_CHARS_AFTER_VARIABLE = 2;
const EXECUTION_STRING_CHARS = 3;
const EXECUTION_STRING_CHARS_AFTER_VARIABLE = 4;
const ENCAPSED_STRING_CHARS_HEREDOC = 5;
const ENCAPSED_STRING_CHARS_AFTER_VARIABLE_HEREDOC = 6;
const EOF_TOKEN = 7;
const HEREDOC_START = 8;
const HEREDOC_END = 9;
const NOWDOC_STRING = 10;
const SENTINEL_ERROR = 11;

// Class table slots.
const C_SPACE = 0;
const C_SPACE_NONL = 1;                  // iswspace, excluding '\r' and '\n'
const C_NAME = 2;                        // iswalnum || '_' || >= 0x80
const C_DIGIT = 3;
const C_XDIGIT = 4;
const C_OCTAL = 5;                       // '0'..'7'
const C_SIMPLE_ESC = 6;                  // n r t v e f \ $ "

// Stacks.
const S_HDR = 0;                         // persistent: packed heredoc headers
const S_CHARS = 1;                       // persistent: word codepoints, flat
const S_CUR = 2;                         // transient: word being scanned

// Registers. All transient. enterScan zeroes them, so a flag left at 0
// does not need a const.
const R_RET = 0;                         // scan_whitespace's bool
const R_HAS = 1;                         // has_content / has_consumed_content
const R_AFTER = 2;                       // is_after_variable
const R_HEREDOC = 3;
const R_EXEC = 4;
const R_SYM = 5;                         // result_symbol, emitted only on success
const R_MATCHED = 6;                     // end_tag_matched
const R_LA = 7;
const R_N = 8;
const R_I = 9;
const R_J = 10;
const R_TMP = 11;
const R_HDR = 12;
const R_BASE = 13;

const CH = (c) => c.codePointAt(0);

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
const one = (c) => [CH(c), CH(c)];

// iswspace(c) && c != '\r' && c != '\n'. The frozen space class is small
// (the 9..13 run is the only place those two sit), so punching the holes
// is the class.
function punch(ranges, holes) {
  const drop = new Set(holes);
  const out = [];
  const push = (lo, hi) => {
    if (lo > hi) return;
    if (out.length && lo <= out[out.length - 1] + 1) {
      if (hi > out[out.length - 1]) out[out.length - 1] = hi;
    } else {
      out.push(lo, hi);
    }
  };
  for (let i = 0; i < ranges.length; i += 2) {
    let lo = ranges[i];
    const hi = ranges[i + 1];
    for (let c = lo; c <= hi; c++) {
      if (drop.has(c)) {
        push(lo, c - 1);
        lo = c + 1;
      }
    }
    push(lo, hi);
  }
  return out;
}

function contains(ranges, cp) {
  for (let i = 0; i < ranges.length; i += 2) {
    if (cp >= ranges[i] && cp <= ranges[i + 1]) return true;
  }
  return false;
}

function build() {
  const ctype = JSON.parse(fs.readFileSync(CTYPE, 'utf8')).classes;
  // Every codepoint >= 0x80 is a name character, whether or not it is
  // alnum. 0x7fffffff is the top of a positive int32 lookahead.
  const name = union(ctype.alnum, one('_'), [0x80, 0x7fffffff]);
  const spaceNonl = punch(ctype.space, [CH('\n'), CH('\r')]);
  if (contains(spaceNonl, CH('\n')) || contains(spaceNonl, CH('\r'))) {
    throw new Error('heredoc whitespace class still contains a newline');
  }
  if (!contains(spaceNonl, CH('\t')) || !contains(spaceNonl, CH(' '))) {
    throw new Error('heredoc whitespace class dropped tab or space');
  }
  if (!contains(name, CH('_')) || !contains(name, 0x80) || contains(name, CH(' '))) {
    throw new Error('name class is not iswalnum || "_" || >= 0x80');
  }

  const a = new Asm();

  // ======================================================================
  // scan
  // ======================================================================
  //
  //   if (valid[SENTINEL_ERROR]) return false;
  //   has_leading_whitespace = false;          // dead, see the header
  //   mark_end;
  //   // first matching valid symbol wins. result_symbol is set before the
  //   // call upstream; a false return throws it away, so emit happens only
  //   // on the true path.
  //   if (valid[ENCAPSED_STRING_CHARS_AFTER_VARIABLE])
  //     return scan_encapsed(..., after=true,  heredoc=false, exec=false);
  //   if (valid[ENCAPSED_STRING_CHARS])
  //     return scan_encapsed(..., after=false, heredoc=false, exec=false);
  //   if (valid[EXECUTION_STRING_CHARS_AFTER_VARIABLE])
  //     return scan_encapsed(..., after=true,  heredoc=false, exec=true);
  //   if (valid[EXECUTION_STRING_CHARS])
  //     return scan_encapsed(..., after=false, heredoc=false, exec=true);
  //   if (valid[ENCAPSED_STRING_CHARS_AFTER_VARIABLE_HEREDOC])
  //     return scan_encapsed(..., after=true,  heredoc=true,  exec=false);
  //   if (valid[ENCAPSED_STRING_CHARS_HEREDOC])
  //     return scan_encapsed(..., after=false, heredoc=true,  exec=false);
  //   if (valid[NOWDOC_STRING]) return scan_nowdoc_string(...);
  //   if (valid[HEREDOC_END])   { ... }
  //   if (!scan_whitespace()) return false;
  //   if (valid[EOF] && eof()) { result = EOF; return true; }
  //   if (valid[HEREDOC_START]) { ... }
  //   if (valid[AUTOMATIC_SEMICOLON]) { ... }
  //   return false;
  a.label('entry');
  a.ifValid(SENTINEL_ERROR, 'fail');
  a.markEnd();

  a.ifNValid(ENCAPSED_STRING_CHARS_AFTER_VARIABLE, 'c_enc');
  a.const_(R_SYM, ENCAPSED_STRING_CHARS_AFTER_VARIABLE);
  a.const_(R_AFTER, 1);
  a.jmp('encapsed');
  a.label('c_enc');
  a.ifNValid(ENCAPSED_STRING_CHARS, 'c_ex_av');
  a.const_(R_SYM, ENCAPSED_STRING_CHARS);
  a.jmp('encapsed');
  a.label('c_ex_av');
  a.ifNValid(EXECUTION_STRING_CHARS_AFTER_VARIABLE, 'c_ex');
  a.const_(R_SYM, EXECUTION_STRING_CHARS_AFTER_VARIABLE);
  a.const_(R_AFTER, 1);
  a.const_(R_EXEC, 1);
  a.jmp('encapsed');
  a.label('c_ex');
  a.ifNValid(EXECUTION_STRING_CHARS, 'c_hd_av');
  a.const_(R_SYM, EXECUTION_STRING_CHARS);
  a.const_(R_EXEC, 1);
  a.jmp('encapsed');
  a.label('c_hd_av');
  a.ifNValid(ENCAPSED_STRING_CHARS_AFTER_VARIABLE_HEREDOC, 'c_hd');
  a.const_(R_SYM, ENCAPSED_STRING_CHARS_AFTER_VARIABLE_HEREDOC);
  a.const_(R_AFTER, 1);
  a.const_(R_HEREDOC, 1);
  a.jmp('encapsed');
  a.label('c_hd');
  a.ifNValid(ENCAPSED_STRING_CHARS_HEREDOC, 'c_now');
  a.const_(R_SYM, ENCAPSED_STRING_CHARS_HEREDOC);
  a.const_(R_HEREDOC, 1);
  a.jmp('encapsed');
  a.label('c_now');
  a.ifNValid(NOWDOC_STRING, 'c_hend');
  a.jmp('nowdoc');
  a.label('c_hend');
  a.ifNValid(HEREDOC_END, 'c_ws');
  a.jmp('hend');
  a.label('c_ws');
  a.call('ws');
  a.ifCmpI('eq', R_RET, 0, 'fail');
  a.ifNValid(EOF_TOKEN, 'c_hstart');
  a.ifEof('emit_eof');
  a.label('c_hstart');
  a.ifNValid(HEREDOC_START, 'c_semi');
  a.jmp('hstart');
  a.label('c_semi');
  a.ifNValid(AUTOMATIC_SEMICOLON, 'fail');
  a.jmp('asemi');
  a.label('emit_eof');
  a.emit(EOF_TOKEN);

  // ======================================================================
  // scan_encapsed_part_string
  // ======================================================================
  //
  //   has_consumed = false;
  //   if (is_heredoc && heredocs.size > 0) {
  //     // whitespace, but not '\r' or '\n' -- those end the line
  //     while (iswspace && lookahead != '\r' && lookahead != '\n') {
  //       advance; has_consumed = true;
  //     }
  //     // walk the top word. a full match whose next char is not a name
  //     // char is the end tag: return false, having consumed it.
  //     if (end_tag_matched) return false;
  //   }
  //   for (has_content = has_consumed;; has_content = true) {
  //     mark_end;
  //     switch (lookahead) { ... }
  //     is_after_variable = false;
  //   }
  a.label('encapsed');
  a.ifCmpI('eq', R_HEREDOC, 0, 'enc_loop');
  a.len(S_HDR, R_TMP);
  a.ifCmpI('eq', R_TMP, 0, 'enc_loop');
  a.label('enc_hd_ws');
  a.ifNClass(C_SPACE_NONL, 'enc_hd_tag');
  a.advance();
  a.const_(R_HAS, 1);
  a.jmp('enc_hd_ws');
  a.label('enc_hd_tag');
  a.call('match_end_tag');
  a.ifCmpI('eq', R_MATCHED, 1, 'fail');

  a.label('enc_loop');
  a.markEnd();
  a.ifChar(CH('"'), 'enc_quote');
  a.ifChar(CH('`'), 'enc_bt');
  a.ifChar(CH('\n'), 'enc_nl');
  a.ifChar(CH('\r'), 'enc_nl');
  a.ifChar(CH('\\'), 'enc_esc');
  a.ifChar(CH('$'), 'enc_dollar');
  a.ifChar(CH('-'), 'enc_dash');
  a.ifChar(CH('['), 'enc_lbrack');
  a.ifChar(CH('{'), 'enc_lbrace');
  a.jmp('enc_default');

  //   case '"':
  //     if (!is_heredoc && !is_execution_string) return has_content;
  //     advance; break;
  a.label('enc_quote');
  a.ifCmpI('ne', R_HEREDOC, 0, 'enc_quote_eat');
  a.ifCmpI('ne', R_EXEC, 0, 'enc_quote_eat');
  a.jmp('ret_has');
  a.label('enc_quote_eat');
  a.advance();
  a.jmp('enc_after');

  //   case '`':
  //     if (is_execution_string) return has_content;
  //     advance; break;
  a.label('enc_bt');
  a.ifCmpI('eq', R_EXEC, 1, 'ret_has');
  a.advance();
  a.jmp('enc_after');

  //   case '\n': case '\r':
  //     if (is_heredoc) return has_content;
  //     advance; break;
  a.label('enc_nl');
  a.ifCmpI('eq', R_HEREDOC, 1, 'ret_has');
  a.advance();
  a.jmp('enc_after');

  //   case '\\':
  //     advance;
  //     if (lookahead == '{') { advance; break; }          // \{ is not an escape
  //     if (is_execution_string && lookahead == '`') return has_content;
  //     if (is_heredoc && lookahead == '\\') { advance; break; }
  //     if (is_escapable_sequence()) return has_content;
  //     break;
  a.label('enc_esc');
  a.advance();
  a.ifNChar(CH('{'), 'enc_esc_nbrace');
  a.advance();
  a.jmp('enc_after');
  a.label('enc_esc_nbrace');
  a.ifCmpI('ne', R_EXEC, 1, 'enc_esc_nexec');
  a.ifChar(CH('`'), 'ret_has');
  a.label('enc_esc_nexec');
  a.ifCmpI('ne', R_HEREDOC, 1, 'enc_esc_seq');
  a.ifNChar(CH('\\'), 'enc_esc_seq');
  a.advance();
  a.jmp('enc_after');

  //   is_escapable_sequence:
  //     n r t v e f \ $ "  -> true, no further advance
  //     'x'                -> advance, return iswxdigit(lookahead)
  //     'u'                -> true (the grammar handles \u{...})
  //     octal              -> iswdigit && '0'..'7', digit not consumed
  // The frozen digit class is ASCII 0-9, so '0'..'7' is that conjunction.
  a.label('enc_esc_seq');
  a.ifClass(C_SIMPLE_ESC, 'ret_has');
  a.ifChar(CH('x'), 'enc_hex');
  a.ifChar(CH('u'), 'ret_has');
  a.ifNClass(C_OCTAL, 'enc_after');
  a.jmp('ret_has');
  a.label('enc_hex');
  a.advance();
  a.ifClass(C_XDIGIT, 'ret_has');
  a.jmp('enc_after');

  //   case '$':
  //     advance;
  //     if ((is_valid_name_char && !iswdigit) || lookahead == '{')
  //       return has_content;
  //     break;
  a.label('enc_dollar');
  a.advance();
  a.ifChar(CH('{'), 'ret_has');
  a.ifNClass(C_NAME, 'enc_after');
  a.ifClass(C_DIGIT, 'enc_after');
  a.jmp('ret_has');

  //   case '-':
  //     if (is_after_variable) {
  //       advance;
  //       if (lookahead == '>') {
  //         advance;
  //         if (is_valid_name_char) return has_content;
  //         break;
  //       }
  //       break;
  //     }
  //     // no break: a '-' that is not after a variable falls into '['
  //   case '[':
  //     if (is_after_variable) return has_content;   // '[' not consumed
  //     advance; break;
  a.label('enc_dash');
  a.ifCmpI('ne', R_AFTER, 1, 'enc_lbrack');
  a.advance();
  a.ifNChar(CH('>'), 'enc_after');
  a.advance();
  a.ifClass(C_NAME, 'ret_has');
  a.jmp('enc_after');
  a.label('enc_lbrack');
  a.ifCmpI('eq', R_AFTER, 1, 'ret_has');
  a.advance();
  a.jmp('enc_after');

  //   case '{':
  //     advance;
  //     if (lookahead == '$') return has_content;
  //     break;
  a.label('enc_lbrace');
  a.advance();
  a.ifChar(CH('$'), 'ret_has');
  a.jmp('enc_after');

  //   default:
  //     if (eof()) return false;
  //     advance;
  a.label('enc_default');
  a.ifEof('fail');
  a.advance();

  //   is_after_variable = false; has_content = true; loop
  a.label('enc_after');
  a.const_(R_AFTER, 0);
  a.const_(R_HAS, 1);
  a.jmp('enc_loop');

  //   return has_content;
  a.label('ret_has');
  a.ifCmpI('eq', R_HAS, 0, 'fail');
  a.emitR(R_SYM);

  // ======================================================================
  // scan_nowdoc_string
  // ======================================================================
  //
  //   if (heredocs.size == 0) return false;
  //   while (iswspace) { advance; has_consumed = true; }
  //   // same end-tag walk as the heredoc arm above
  //   if (end_tag_matched) return false;
  //   for (has_content = has_consumed;; has_content = true) {
  //     mark_end;
  //     if (lookahead == '\n' || lookahead == '\r') return has_content;
  //     if (eof()) return false;
  //     advance;
  //   }
  a.label('nowdoc');
  a.const_(R_SYM, NOWDOC_STRING);
  a.len(S_HDR, R_TMP);
  a.ifCmpI('eq', R_TMP, 0, 'fail');
  a.label('nd_ws');
  a.ifNClass(C_SPACE, 'nd_tag');
  a.advance();
  a.const_(R_HAS, 1);
  a.jmp('nd_ws');
  a.label('nd_tag');
  a.call('match_end_tag');
  a.ifCmpI('eq', R_MATCHED, 1, 'fail');
  a.label('nd_loop');
  a.markEnd();
  a.ifChar(CH('\n'), 'ret_has');
  a.ifChar(CH('\r'), 'ret_has');
  a.ifEof('fail');
  a.advance();
  a.const_(R_HAS, 1);
  a.jmp('nd_loop');

  // ======================================================================
  // HEREDOC_END
  // ======================================================================
  //
  //   if (heredocs.size == 0) return false;
  //   while (iswspace) skip;
  //   word = scan_heredoc_word();
  //   if (!string_eq(&word, &array_back(heredocs)->word)) return false;
  //   mark_end;
  //   pop; return true;
  a.label('hend');
  a.len(S_HDR, R_TMP);
  a.ifCmpI('eq', R_TMP, 0, 'fail');
  a.label('he_ws');
  a.ifNClass(C_SPACE, 'he_word');
  a.skip();
  a.jmp('he_ws');
  a.label('he_word');
  a.call('scan_word');
  a.peek(S_HDR, R_HDR, 0);
  a.alui('sar', R_HDR, 1);
  a.ifCmp('ne', R_N, R_HDR, 'fail');
  a.len(S_CHARS, R_BASE);
  a.alu('sub', R_BASE, R_N);
  a.const_(R_I, 0);
  a.label('he_cmp');
  a.ifCmp('ge', R_I, R_N, 'he_match');
  a.mov(R_J, R_BASE);
  a.alu('add', R_J, R_I);
  a.getidx(S_CHARS, R_TMP, R_J);
  a.getidx(S_CUR, R_LA, R_I);
  a.ifCmp('ne', R_TMP, R_LA, 'fail');
  a.alui('add', R_I, 1);
  a.jmp('he_cmp');
  a.label('he_match');
  a.markEnd();
  a.pop(S_HDR, R_TMP);
  a.label('he_pop');
  a.ifCmpI('eq', R_N, 0, 'he_emit');
  a.pop(S_CHARS, R_TMP);
  a.alui('sub', R_N, 1);
  a.jmp('he_pop');
  a.label('he_emit');
  a.emit(HEREDOC_END);

  // ======================================================================
  // HEREDOC_START
  // ======================================================================
  //
  //   while (iswspace) skip;
  //   word = scan_heredoc_word();
  //   if (word.size == 0) return false;
  //   mark_end;
  //   push; return true;
  a.label('hstart');
  a.label('hs_ws');
  a.ifNClass(C_SPACE, 'hs_word');
  a.skip();
  a.jmp('hs_ws');
  a.label('hs_word');
  a.call('scan_word');
  a.ifCmpI('eq', R_N, 0, 'fail');
  a.markEnd();
  a.const_(R_I, 0);
  a.label('hs_copy');
  a.ifCmp('ge', R_I, R_N, 'hs_push');
  a.getidx(S_CUR, R_TMP, R_I);
  a.push(S_CHARS, R_TMP);
  a.alui('add', R_I, 1);
  a.jmp('hs_copy');
  a.label('hs_push');
  // flag bit is 0. heredoc_new sets end_word_indentation_allowed false.
  a.mov(R_HDR, R_N);
  a.alui('shl', R_HDR, 1);
  a.push(S_HDR, R_HDR);
  a.emit(HEREDOC_START);

  // ======================================================================
  // AUTOMATIC_SEMICOLON
  // ======================================================================
  //
  //   if (lookahead != '?') return false;
  //   advance;
  //   return lookahead == '>';          // '>' is not consumed
  // The only mark_end is the one at the top of scan(), before whitespace.
  a.label('asemi');
  a.ifNChar(CH('?'), 'fail');
  a.advance();
  a.ifNChar(CH('>'), 'fail');
  a.emit(AUTOMATIC_SEMICOLON);

  // ======================================================================
  // scan_whitespace
  // ======================================================================
  //
  //   for (;;) {
  //     while (iswspace) advance;                 // advance, not skip
  //     if (lookahead == '/') {
  //       advance;
  //       if (lookahead == '/') {
  //         advance;
  //         while (lookahead != 0 && lookahead != '\n') advance;
  //       } else {
  //         return false;                         // the one '/' stays consumed
  //       }
  //     } else {
  //       return true;
  //     }
  //   }
  // A '/' that is not '//' fails the whole scan. '#' comments are not
  // skipped here; the ordinary lexer owns them.
  a.label('ws');
  a.label('ws_sp');
  a.ifNClass(C_SPACE, 'ws_sl');
  a.advance();
  a.jmp('ws_sp');
  a.label('ws_sl');
  a.ifNChar(CH('/'), 'ws_ok');
  a.advance();
  a.ifNChar(CH('/'), 'ws_bad');
  a.advance();
  a.label('ws_cmt');
  a.ifChar(0, 'ws_sp');
  a.ifChar(CH('\n'), 'ws_sp');
  a.advance();
  a.jmp('ws_cmt');
  a.label('ws_ok');
  a.const_(R_RET, 1);
  a.ret();
  a.label('ws_bad');
  a.const_(R_RET, 0);
  a.ret();

  // ======================================================================
  // scan_heredoc_word
  // ======================================================================
  //
  //   while (is_valid_name_char) { push(lookahead); advance; }
  // Leaves the length in R_N and the codepoints on S_CUR.
  a.label('scan_word');
  a.clear(S_CUR);
  a.label('sw_loop');
  a.ifNClass(C_NAME, 'sw_done');
  a.lookahead(R_LA);
  a.push(S_CUR, R_LA);
  a.advance();
  a.jmp('sw_loop');
  a.label('sw_done');
  a.len(S_CUR, R_N);
  a.ret();

  // ======================================================================
  // The end-tag walk shared by nowdoc and encapsed heredocs.
  // ======================================================================
  //
  //   end_tag_matched = false;
  //   tag = array_back(heredocs)->word;
  //   for (i = 0; i < tag.size; i++) {
  //     if (lookahead != tag[i]) break;
  //     advance;
  //     has_consumed = true;
  //     end_tag_matched = (i == tag.size - 1 && !is_valid_name_char);
  //   }
  // Not scan_heredoc_word: a mismatch stops before the bad character, and
  // a full match followed by another name character is not the end tag.
  // R_MATCHED is 1 only on that full match. R_HAS is set, never cleared.
  a.label('match_end_tag');
  a.peek(S_HDR, R_HDR, 0);
  a.alui('sar', R_HDR, 1);
  a.len(S_CHARS, R_BASE);
  a.alu('sub', R_BASE, R_HDR);
  a.const_(R_I, 0);
  a.const_(R_MATCHED, 0);
  a.label('met_loop');
  a.ifCmp('ge', R_I, R_HDR, 'met_done');
  a.mov(R_J, R_BASE);
  a.alu('add', R_J, R_I);
  a.getidx(S_CHARS, R_TMP, R_J);
  a.lookahead(R_LA);
  a.ifCmp('ne', R_LA, R_TMP, 'met_done');
  a.advance();
  a.const_(R_HAS, 1);
  a.mov(R_J, R_HDR);
  a.alui('sub', R_J, 1);
  a.ifCmp('ne', R_I, R_J, 'met_next');
  a.ifClass(C_NAME, 'met_next');
  a.const_(R_MATCHED, 1);
  a.label('met_next');
  a.alui('add', R_I, 1);
  a.jmp('met_loop');
  a.label('met_done');
  a.ret();

  a.label('fail');
  a.fail();

  return {
    entry: 0,
    regPersist: 0,
    stacks: [{ persist: true }, { persist: true }, { persist: false }],
    stackInit: [],
    classes: [
      ctype.space,
      spaceNonl,
      name,
      ctype.digit,
      ctype.xdigit,
      [CH('0'), CH('7')],
      union(one('n'), one('r'), one('t'), one('v'), one('e'), one('f'),
            one('\\'), one('$'), one('"')),
    ],
    maps: [],
    strings: [],
    validSets: [],
    jumpTable: [],
    code: a.build(),
  };
}

module.exports = { build };
