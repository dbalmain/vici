// tree-sitter-cpp 0.23.4's scanner, hand-compiled to scanner-VM bytecode.
// Upstream source is reproduced in comments so the two can be diffed by eye;
// that is the only review this port gets.
//
// `src/scanner.c` is 148 lines and two external tokens. The whole job is one
// raw-string delimiter, a `wchar_t[16]` carried from the opening
// `RAW_STRING_DELIMITER` to `RAW_STRING_CONTENT` and then to the closing
// delimiter. One string, not a stack of them, so html's three-stack encoding
// (tag type, per-name length, flat bytes) is more machinery than this needs.
// One persistent stack holds the code points. Its length is
// `delimiter_length`.
//
// That is the equivalence upstream's serializer already has. `serialize`
// copies `delimiter_length * sizeof(wchar_t)` bytes and nothing else: no
// separate length field, and not the zeroed tail `reset` writes. On the
// machine that recorded the traces `wchar_t` is 4 bytes and `lookahead` is
// `int32_t`, so each stored element is the code point with nothing truncated.
// A length-0 delimiter, the initial state and the state after a close, is the
// empty stack.
//
// Two upstream behaviours are transcribed rather than repaired:
//
// * The length check runs before the `(` check, so a 16-character delimiter
//   is rejected even when the next character is `(`. The spec allows 16. The
//   array holds 16. The scan does not accept 16.
// * A failed opening scan leaves the characters it already stored. The parser
//   deserializes the previous state before the next external scan, which is
//   what throws them away. The port mutates the same way.
//
// `iswspace` is the `space` class in `harness/ctype/wctype.utf8.json`, not
// the host's. `result_symbol` is published by `emit` as the program halts.
// Replay checks the symbol only when the scan returns true.
'use strict';
const fs = require('fs');
const path = require('path');
const { Asm } = require('../../spike/scanner-vm/asm.js');

const CTYPE = path.join(__dirname, '..', 'ctype', 'wctype.utf8.json');

// scanner.c's `enum TokenType`. The order is load-bearing: `valid_symbols`
// is indexed by it.
const RAW_STRING_DELIMITER = 0;
const RAW_STRING_CONTENT = 1;

// The spec's limit, and the array bound. The scan rejects this length.
const MAX_DELIMITER_LENGTH = 16;

// Class table slot.
const C_SPACE = 0;

// One persistent stack: the delimiter's code points, in order.
const S_DELIM = 0;

// Registers, all transient. Cleared at the start of every scan.
const R_LEN = 0;                          // delimiter_length
const R_I = 1;                            // closing-delimiter index
const R_IDX = 2;                          // content's delimiter_index, or -1
const R_LA = 3;
const R_CH = 4;

const CH = (c) => c.codePointAt(0);

function build() {
  const ctype = JSON.parse(fs.readFileSync(CTYPE, 'utf8')).classes;
  const a = new Asm();

  // ======================================================================
  // tree_sitter_cpp_external_scanner_scan
  // ======================================================================

  //   if (valid_symbols[RAW_STRING_DELIMITER] && valid_symbols[RAW_STRING_CONTENT])
  //     return false;   // error recovery
  a.label('entry');
  a.ifNValid(RAW_STRING_DELIMITER, 'one');
  a.ifValid(RAW_STRING_CONTENT, 'fail');

  //   if (valid_symbols[RAW_STRING_DELIMITER]) {
  //     lexer->result_symbol = RAW_STRING_DELIMITER;
  //     return scan_raw_string_delimiter(scanner, lexer);
  //   }
  a.label('one');
  a.ifValid(RAW_STRING_DELIMITER, 'delim');

  //   if (valid_symbols[RAW_STRING_CONTENT]) {
  //     lexer->result_symbol = RAW_STRING_CONTENT;
  //     return scan_raw_string_content(scanner, lexer);
  //   }
  //   return false;
  a.ifValid(RAW_STRING_CONTENT, 'content');
  a.jmp('fail');

  // ======================================================================
  // scan_raw_string_delimiter
  // ======================================================================

  //   if (scanner->delimiter_length > 0) {
  //     // Closing delimiter: must exactly match the opening delimiter.
  //     for (int i = 0; i < scanner->delimiter_length; ++i) {
  //       if (lexer->lookahead != scanner->delimiter[i]) return false;
  //       advance(lexer);
  //     }
  //     reset(scanner);
  //     return true;
  //   }
  a.label('delim');
  a.len(S_DELIM, R_LEN);
  a.ifCmpI('eq', R_LEN, 0, 'open');
  a.const_(R_I, 0);
  a.label('close_loop');
  a.ifCmp('ge', R_I, R_LEN, 'close_ok');
  a.lookahead(R_LA);
  a.getidx(S_DELIM, R_CH, R_I);
  a.ifCmp('ne', R_LA, R_CH, 'fail');
  a.advance();
  a.alui('add', R_I, 1);
  a.jmp('close_loop');
  a.label('close_ok');
  // reset(): length 0, and the array is zeroed. The zeros are not serialized
  // and no later read looks past the length, so clearing the stack is the
  // whole observable effect.
  a.clear(S_DELIM);
  a.emit(RAW_STRING_DELIMITER);

  //   // Opening delimiter: record the d-char-sequence up to (.
  //   for (;;) {
  //     if (delimiter_length >= MAX_DELIMITER_LENGTH || lexer->eof(lexer) ||
  //         lexer->lookahead == '\\' || iswspace(lexer->lookahead))
  //       return false;
  //     if (lexer->lookahead == '(')
  //       return scanner->delimiter_length > 0;
  //     scanner->delimiter[scanner->delimiter_length++] = lexer->lookahead;
  //     advance(lexer);
  //   }
  //
  // The length test is first, so sixteen stored characters return false
  // without looking at the next one. A delimiter of exactly 16 never matches.
  a.label('open');
  a.label('open_loop');
  a.len(S_DELIM, R_LEN);
  a.ifCmpI('ge', R_LEN, MAX_DELIMITER_LENGTH, 'fail');
  a.ifEof('fail');
  a.ifChar(CH('\\'), 'fail');
  a.ifClass(C_SPACE, 'fail');
  a.ifChar(CH('('), 'open_paren');
  a.lookahead(R_LA);
  a.push(S_DELIM, R_LA);
  a.advance();
  a.jmp('open_loop');
  a.label('open_paren');
  a.len(S_DELIM, R_LEN);
  a.ifCmpI('eq', R_LEN, 0, 'fail');
  a.emit(RAW_STRING_DELIMITER);

  // ======================================================================
  // scan_raw_string_content
  // ======================================================================

  //   for (int delimiter_index = -1;;) {
  //     if (lexer->eof(lexer)) { lexer->mark_end(lexer); return true; }
  //     if (delimiter_index >= 0) {
  //       if (delimiter_index == scanner->delimiter_length) {
  //         if (lexer->lookahead == '"') return true;
  //         delimiter_index = -1;
  //       } else if (lexer->lookahead == scanner->delimiter[delimiter_index]) {
  //         delimiter_index += 1;
  //       } else {
  //         delimiter_index = -1;
  //       }
  //     }
  //     if (delimiter_index == -1 && lexer->lookahead == ')') {
  //       lexer->mark_end(lexer);
  //       delimiter_index = 0;
  //     }
  //     advance(lexer);
  //   }
  //
  // `mark_end` on `)` excludes the closer from the token. The advances after
  // it are lookahead: the parser rewinds to the mark, and the `)` and the
  // closing delimiter are separate tokens. A `)` that is not followed by the
  // delimiter and `"` is content, because the next `)` calls `mark_end` again
  // and moves the end forward. EOF marks at the current position, which
  // overwrites a tentative `)` and includes it.
  a.label('content');
  a.const_(R_IDX, -1);
  a.label('co_loop');
  a.ifEof('co_eof');
  a.ifCmpI('lt', R_IDX, 0, 'co_paren');
  a.len(S_DELIM, R_LEN);
  a.ifCmp('ne', R_IDX, R_LEN, 'co_match');
  a.ifChar(CH('"'), 'co_done');
  a.const_(R_IDX, -1);
  a.jmp('co_paren');
  a.label('co_match');
  a.lookahead(R_LA);
  a.getidx(S_DELIM, R_CH, R_IDX);
  a.ifCmp('ne', R_LA, R_CH, 'co_nomatch');
  a.alui('add', R_IDX, 1);
  a.jmp('co_paren');
  a.label('co_nomatch');
  a.const_(R_IDX, -1);
  a.label('co_paren');
  a.ifCmpI('ne', R_IDX, -1, 'co_adv');
  a.ifNChar(CH(')'), 'co_adv');
  a.markEnd();
  a.const_(R_IDX, 0);
  a.label('co_adv');
  a.advance();
  a.jmp('co_loop');
  a.label('co_eof');
  a.markEnd();
  a.emit(RAW_STRING_CONTENT);
  a.label('co_done');
  a.emit(RAW_STRING_CONTENT);

  a.label('fail');
  a.fail();

  return {
    entry: 0,
    regPersist: 0,
    stacks: [
      { persist: true },                   // delimiter code points
    ],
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
