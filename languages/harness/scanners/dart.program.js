// tree-sitter-dart 0.1.0's 130-line scanner, hand-compiled to scanner-VM
// bytecode. The upstream C appears beside its instruction sequences.
//
// The scanner keeps no state (create returns NULL, serialize writes nothing),
// so nothing persists.
'use strict';
const ctype = require('../ctype/wctype.utf8.json').classes;
const { Asm } = require('../../spike/scanner-vm/asm.js');

// enum TokenType
const TEMPLATE_CHARS_SINGLE = 0;
const TEMPLATE_CHARS_DOUBLE = 1;
const TEMPLATE_CHARS_SINGLE_SINGLE = 2;
const TEMPLATE_CHARS_DOUBLE_SINGLE = 3;
const TEMPLATE_CHARS_RAW_SLASH = 4;
const BLOCK_COMMENT = 5;
const DOCUMENTATION_BLOCK_COMMENT = 6;

const R_SYM = 0;                          // lexer->result_symbol
const R_HAS = 1;                          // scan_templates' has_content
const R_DOC = 2;                          // documentation_comment
const R_AFTER = 3;                        // after_star
const R_DEPTH = 4;                        // nesting_depth

const C_SPACE = 0;                        // iswspace

const CH = (c) => c.codePointAt(0);

function build() {
  const a = new Asm();

  // if (valid_symbols[TEMPLATE_CHARS_DOUBLE] || valid_symbols[TEMPLATE_CHARS_SINGLE] ||
  //     valid_symbols[TEMPLATE_CHARS_DOUBLE_SINGLE] || valid_symbols[TEMPLATE_CHARS_SINGLE_SINGLE]) {
  //   return scan_templates(lexer, valid_symbols);
  // }
  a.label('entry');
  a.ifValid(TEMPLATE_CHARS_DOUBLE, 'templates');
  a.ifValid(TEMPLATE_CHARS_SINGLE, 'templates');
  a.ifValid(TEMPLATE_CHARS_DOUBLE_SINGLE, 'templates');
  a.ifValid(TEMPLATE_CHARS_SINGLE_SINGLE, 'templates');

  // while (iswspace(lexer->lookahead)) lexer->advance(lexer, true);
  // if (lexer->lookahead == '/') return scan_multiline_comments(lexer);
  // return false;
  a.label('skip_space').ifNClass(C_SPACE, 'comment_check');
  a.skip().jmp('skip_space');
  a.label('comment_check').ifNChar(CH('/'), 'fail');

  // static bool scan_multiline_comments(TSLexer *lexer) {
  //   bool documentation_comment = false;
  //   advance(lexer);
  //   if (lexer->lookahead != '*') return false;
  //   advance(lexer);
  //   if (lexer->lookahead == '*') documentation_comment = true;
  //   bool after_star = false;
  //   unsigned nesting_depth = 1;
  a.advance().ifNChar(CH('*'), 'fail');
  a.advance().const_(R_DOC, 0).ifNChar(CH('*'), 'comment_start');
  a.const_(R_DOC, 1);
  a.label('comment_start').const_(R_AFTER, 0).const_(R_DEPTH, 1);

  //   for (;;) {
  //     switch (lexer->lookahead) {
  //       case '\0':
  //         return false;
  //       case '*':
  //         advance(lexer);
  //         after_star = true;
  //         break;
  //       case '/':
  //         if (after_star) {
  //           advance(lexer);
  //           after_star = false;
  //           nesting_depth--;
  //           if (nesting_depth == 0) {
  //             lexer->result_symbol = documentation_comment
  //                 ? DOCUMENTATION_BLOCK_COMMENT : BLOCK_COMMENT;
  //             return true;
  //           }
  //         } else {
  //           advance(lexer);
  //           after_star = false;
  //           if (lexer->lookahead == '*') {
  //             nesting_depth++;
  //             advance(lexer);
  //           }
  //         }
  //         break;
  //       default:
  //         advance(lexer);
  //         after_star = false;
  //         break;
  //     }
  //   }
  a.label('comment_loop').ifChar(0, 'fail');
  a.ifNChar(CH('*'), 'comment_slash');
  a.advance().const_(R_AFTER, 1).jmp('comment_loop');
  a.label('comment_slash').ifNChar(CH('/'), 'comment_other');
  a.ifCmpI('eq', R_AFTER, 0, 'comment_open');
  a.advance().const_(R_AFTER, 0).alui('sub', R_DEPTH, 1);
  a.ifCmpI('ne', R_DEPTH, 0, 'comment_loop');
  a.ifCmpI('eq', R_DOC, 0, 'comment_plain');
  a.emit(DOCUMENTATION_BLOCK_COMMENT);
  a.label('comment_plain').emit(BLOCK_COMMENT);
  a.label('comment_open').advance().const_(R_AFTER, 0);
  a.ifNChar(CH('*'), 'comment_loop');
  a.alui('add', R_DEPTH, 1).advance().jmp('comment_loop');
  a.label('comment_other').advance().const_(R_AFTER, 0).jmp('comment_loop');

  // static bool scan_templates(TSLexer *lexer, const bool *valid_symbols) {
  //   if (valid_symbols[TEMPLATE_CHARS_DOUBLE]) result = TEMPLATE_CHARS_DOUBLE;
  //   else if (valid_symbols[TEMPLATE_CHARS_SINGLE]) result = TEMPLATE_CHARS_SINGLE;
  //   else if (valid_symbols[TEMPLATE_CHARS_SINGLE_SINGLE]) result = TEMPLATE_CHARS_SINGLE_SINGLE;
  //   else result = TEMPLATE_CHARS_DOUBLE_SINGLE;
  a.label('templates').const_(R_SYM, TEMPLATE_CHARS_DOUBLE);
  a.ifValid(TEMPLATE_CHARS_DOUBLE, 'template_start');
  a.const_(R_SYM, TEMPLATE_CHARS_SINGLE).ifValid(TEMPLATE_CHARS_SINGLE, 'template_start');
  a.const_(R_SYM, TEMPLATE_CHARS_SINGLE_SINGLE).ifValid(TEMPLATE_CHARS_SINGLE_SINGLE, 'template_start');
  a.const_(R_SYM, TEMPLATE_CHARS_DOUBLE_SINGLE);
  a.label('template_start').const_(R_HAS, 0);

  //   for (bool has_content = false;; has_content = true) {
  //     lexer->mark_end(lexer);
  //     switch (lexer->lookahead) {
  //       case '\'':
  //       case '"':
  //         return has_content;
  //       case '\n':
  //         if (valid_symbols[TEMPLATE_CHARS_DOUBLE_SINGLE] ||
  //             valid_symbols[TEMPLATE_CHARS_SINGLE_SINGLE]) return false;
  //         advance(lexer);
  //         break;
  //       case '\0':
  //         return false;
  //       case '$':
  //         return has_content;
  //       case '\\':
  //         if (valid_symbols[TEMPLATE_CHARS_RAW_SLASH]) {
  //           lexer->result_symbol = TEMPLATE_CHARS_RAW_SLASH;
  //           advance(lexer);
  //         } else {
  //           return has_content;
  //         }
  //         break;
  //       default:
  //         advance(lexer);
  //     }
  //   }
  a.label('template_loop').markEnd();
  a.ifChar(CH("'"), 'template_stop');
  a.ifChar(CH('"'), 'template_stop');
  a.ifNChar(CH('\n'), 'template_nul');
  a.ifValid(TEMPLATE_CHARS_DOUBLE_SINGLE, 'fail');
  a.ifValid(TEMPLATE_CHARS_SINGLE_SINGLE, 'fail');
  a.jmp('template_next');
  a.label('template_nul').ifChar(0, 'fail');
  a.ifChar(CH('$'), 'template_stop');
  a.ifNChar(CH('\\'), 'template_next');
  a.ifNValid(TEMPLATE_CHARS_RAW_SLASH, 'template_stop');
  a.const_(R_SYM, TEMPLATE_CHARS_RAW_SLASH);
  a.label('template_next').advance().const_(R_HAS, 1).jmp('template_loop');
  a.label('template_stop').ifCmpI('eq', R_HAS, 0, 'fail');
  a.emitR(R_SYM);

  a.label('fail').fail();

  return {
    entry: 0,
    regPersist: 0,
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
