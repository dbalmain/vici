// tree-sitter-julia 0.23.1's 184-line scanner, hand-compiled to scanner-VM
// bytecode. The upstream C appears beside its instruction sequences.
//
// The scanner keeps no state (create returns NULL, serialize writes nothing),
// so nothing persists.
//
// A scan that fails part-way leaves the lexer where it stopped, and upstream
// goes straight on to the next check from there: a failed block comment
// leaves the position at end of input for the content checks that follow.
// The port falls through the same way, without resetting.
'use strict';
const { Asm } = require('../../spike/scanner-vm/asm.js');

// enum TokenType
const BLOCK_COMMENT_REST = 0;
const IMMEDIATE_PAREN = 1;
const IMMEDIATE_BRACKET = 2;
const IMMEDIATE_BRACE = 3;
const IMMEDIATE_STRING_START = 4;
const IMMEDIATE_COMMAND_START = 5;
const CONTENT_CMD_1 = 6;
const CONTENT_CMD_1_RAW = 7;
const CONTENT_CMD_3 = 8;
const CONTENT_CMD_3_RAW = 9;
const CONTENT_STR_1 = 10;
const CONTENT_STR_1_RAW = 11;
const CONTENT_STR_3 = 12;
const CONTENT_STR_3_RAW = 13;
const END_CMD = 14;
const END_STR = 15;

const R_HAS = 0;                          // scan_content's has_content
const R_AFTER = 1;                        // scan_block_comment's after_eq
const R_DEPTH = 2;                        // scan_block_comment's nesting_depth

const CH = (c) => c.codePointAt(0);

// static bool scan_content(TSLexer *lexer, TSSymbol content_symbol, char end_char,
//                          unsigned n_delim, bool interp) {
//   TSSymbol end_symbol = (end_char == '"') ? END_STR : END_CMD;
//   bool has_content = false;
//   int32_t next;
//   while ((next = lexer->lookahead)) {
//     mark_end(lexer);
//     if (interp && (next == '$' || next == '\\')) {
//       lexer->result_symbol = content_symbol;
//       return has_content;
//     } else if (next == '\\') {
//       advance(lexer);
//       next = lexer->lookahead;
//       if (next == end_char || next == '\\') {
//         lexer->result_symbol = content_symbol;
//         return has_content;
//       }
//     } else {
//       bool is_end_delimiter = true;
//       for (unsigned i = 1; i <= n_delim; i++) {
//         if (lexer->lookahead == end_char) advance(lexer);
//         else { is_end_delimiter = false; break; }
//       }
//       if (is_end_delimiter) {
//         if (has_content) { lexer->result_symbol = content_symbol; return true; }
//         else { mark_end(lexer); lexer->result_symbol = end_symbol; return true; }
//       }
//     }
//     advance(lexer);
//     has_content = true;
//   }
//   return false;
// }
//
// One copy per call site, since content_symbol, end_char, n_delim and interp
// are constants at each. `next` is the label a false return falls through to.
function scanContent(a, sym, endChar, nDelim, interp, next) {
  const L = (s) => `content${sym}_${s}`;
  const endSym = endChar === '"' ? END_STR : END_CMD;
  const end = CH(endChar);
  a.const_(R_HAS, 0);
  a.label(L('loop')).ifChar(0, next);
  a.markEnd();
  if (interp) {
    a.ifChar(CH('$'), L('stop'));
    a.ifChar(CH('\\'), L('stop'));
  } else {
    a.ifNChar(CH('\\'), L('delim'));
    a.advance();
    a.ifChar(end, L('stop'));
    a.ifChar(CH('\\'), L('stop'));
    a.jmp(L('next'));
  }
  a.label(L('delim'));
  for (let i = 1; i <= nDelim; i++) a.ifNChar(end, L('next')).advance();
  a.ifCmpI('eq', R_HAS, 0, L('end'));
  a.emit(sym);
  a.label(L('end')).markEnd().emit(endSym);
  a.label(L('next')).advance().const_(R_HAS, 1).jmp(L('loop'));
  a.label(L('stop')).ifCmpI('eq', R_HAS, 0, next);
  a.emit(sym);
}

function build() {
  const a = new Asm();

  // if (valid_symbols[IMMEDIATE_PAREN] && lexer->lookahead == '(') {
  //   lexer->result_symbol = IMMEDIATE_PAREN; return true;
  // } else if ... '[' IMMEDIATE_BRACKET, '{' IMMEDIATE_BRACE,
  //   '"' IMMEDIATE_STRING_START, '`' IMMEDIATE_COMMAND_START
  a.label('entry');
  const immediates = [
    [IMMEDIATE_PAREN, '('],
    [IMMEDIATE_BRACKET, '['],
    [IMMEDIATE_BRACE, '{'],
    [IMMEDIATE_STRING_START, '"'],
    [IMMEDIATE_COMMAND_START, '`'],
  ];
  for (const [sym, c] of immediates) {
    a.ifNValid(sym, `imm${sym}_no`).ifNChar(CH(c), `imm${sym}_no`).emit(sym);
    a.label(`imm${sym}_no`);
  }

  // if (valid_symbols[BLOCK_COMMENT_REST] && scan_block_comment(lexer)) return true;
  //
  // static bool scan_block_comment(TSLexer *lexer) {
  //   bool after_eq = false;
  //   unsigned nesting_depth = 1;
  //   for (;;) {
  //     switch (lexer->lookahead) {
  //       case '=':
  //         advance(lexer);
  //         after_eq = true;
  //         break;
  //       case '#':
  //         advance(lexer);
  //         if (after_eq) {
  //           after_eq = false;
  //           nesting_depth--;
  //           if (nesting_depth == 0) {
  //             lexer->result_symbol = BLOCK_COMMENT_REST;
  //             return true;
  //           }
  //         } else {
  //           after_eq = false;
  //           if (lexer->lookahead == '=') {
  //             advance(lexer);
  //             nesting_depth++;
  //           }
  //         }
  //         break;
  //       case '\0':
  //         return false;
  //       default:
  //         advance(lexer);
  //         after_eq = false;
  //         break;
  //     }
  //   }
  // }
  a.ifNValid(BLOCK_COMMENT_REST, 'content');
  a.const_(R_AFTER, 0).const_(R_DEPTH, 1);
  a.label('comment_loop').ifNChar(CH('='), 'comment_hash');
  a.advance().const_(R_AFTER, 1).jmp('comment_loop');
  a.label('comment_hash').ifNChar(CH('#'), 'comment_nul');
  a.advance().ifCmpI('eq', R_AFTER, 0, 'comment_open');
  a.const_(R_AFTER, 0).alui('sub', R_DEPTH, 1);
  a.ifCmpI('ne', R_DEPTH, 0, 'comment_loop');
  a.emit(BLOCK_COMMENT_REST);
  a.label('comment_open').ifNChar(CH('='), 'comment_loop');
  a.advance().alui('add', R_DEPTH, 1).jmp('comment_loop');
  a.label('comment_nul').ifChar(0, 'content');
  a.advance().const_(R_AFTER, 0).jmp('comment_loop');

  // if (valid_symbols[CONTENT_STR_1] && scan_content(lexer, CONTENT_STR_1, '"', 1, true)) return true;
  // ... and so on for STR_3, CMD_1, CMD_3, then the four _RAW variants with interp false.
  const contents = [
    [CONTENT_STR_1, '"', 1, true],
    [CONTENT_STR_3, '"', 3, true],
    [CONTENT_CMD_1, '`', 1, true],
    [CONTENT_CMD_3, '`', 3, true],
    [CONTENT_STR_1_RAW, '"', 1, false],
    [CONTENT_STR_3_RAW, '"', 3, false],
    [CONTENT_CMD_1_RAW, '`', 1, false],
    [CONTENT_CMD_3_RAW, '`', 3, false],
  ];
  a.label('content');
  contents.forEach(([sym, endChar, nDelim, interp], i) => {
    const next = i + 1 < contents.length ? `check${i + 1}` : 'fail';
    if (i > 0) a.label(`check${i}`);
    a.ifNValid(sym, next);
    scanContent(a, sym, endChar, nDelim, interp, next);
  });

  // return false;
  a.label('fail').fail();

  return {
    entry: 0,
    regPersist: 0,
    stacks: [],
    stackInit: [],
    classes: [],
    maps: [],
    strings: [],
    validSets: [],
    jumpTable: [],
    code: a.build(),
  };
}

module.exports = { build };
