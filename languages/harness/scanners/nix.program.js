// tree-sitter-nix 0.1.0's 238-line scanner, hand-compiled to scanner-VM
// bytecode. The upstream C appears beside its instruction sequences.
//
// The scanner is stateless: create returns NULL and serialize writes nothing.
// Each `for (bool has_content = false;; has_content = true)` loop keeps its
// flag in R_HAS, set at the bottom of every pass that does not return, as the
// C's increment clause does.
//
// Seven instructions can be removed without any trace noticing, and none of
// them can be observed. Five are the loops' initialisers (`has_content`,
// `have_sep`, `have_after_sep` = false): the VM starts each scan with every
// register at 0 and a scan runs at most one loop. scan_path_fragment's
// `return has_content` is always true, because the caller has already seen a
// path character. And the PATH_START validity test never decides: parser.c's
// external states that reach it (PATH_START alone, or with PATH_FRAGMENT)
// always admit PATH_START. The other 63 source-call removals each change a
// trace. Counted per emitted instruction there are 13 survivors: the entry
// loop's one call emits six ifNValid tests, and each alone is unobservable,
// since every external state but the all-valid one has at least four tokens
// invalid.
'use strict';
const { Asm } = require('../../spike/scanner-vm/asm.js');

// enum TokenType
const STRING_FRAGMENT = 0;
const INDENTED_STRING_FRAGMENT = 1;
const PATH_START = 2;
const PATH_FRAGMENT = 3;
const DOLLAR_ESCAPE = 4;
const INDENTED_DOLLAR_ESCAPE = 5;

const R_HAS = 0;                          // has_content
const R_SEP = 1;                          // scan_path_start's have_sep
const R_AFTER = 2;                        // scan_path_start's have_after_sep

const C_PATH = 0;                         // is_path_char
const C_BLANK = 1;                        // scan_path_start's skipped whitespace

const CH = (c) => c.codePointAt(0);

function build() {
  const a = new Asm();

  // if (valid_symbols[STRING_FRAGMENT] &&
  //     valid_symbols[INDENTED_STRING_FRAGMENT] && valid_symbols[PATH_START] &&
  //     valid_symbols[PATH_FRAGMENT] && valid_symbols[DOLLAR_ESCAPE] &&
  //     valid_symbols[INDENTED_DOLLAR_ESCAPE]) {
  //   return false;
  // }
  a.label('entry');
  for (const t of [STRING_FRAGMENT, INDENTED_STRING_FRAGMENT, PATH_START,
                   PATH_FRAGMENT, DOLLAR_ESCAPE, INDENTED_DOLLAR_ESCAPE]) {
    a.ifNValid(t, 'dispatch');
  }
  a.fail();

  // else if (valid_symbols[STRING_FRAGMENT]) {
  //   if (lexer->lookahead == '\\') {
  //     return scan_dollar_escape(lexer);
  //   }
  //   return scan_string_fragment(lexer);
  // }
  a.label('dispatch');
  a.ifNValid(STRING_FRAGMENT, 'indented');
  a.ifNChar(CH('\\'), 'string_fragment');

  // static bool scan_dollar_escape(TSLexer *lexer) {
  //   lexer->result_symbol = DOLLAR_ESCAPE;
  //   advance(lexer);
  //   lexer->mark_end(lexer);
  //   if (lexer->lookahead == '$') {
  //     return true;
  //   } else {
  //     return false;
  //   }
  // }
  a.advance().markEnd();
  a.ifNChar(CH('$'), 'fail');
  a.emit(DOLLAR_ESCAPE);

  // static bool scan_string_fragment(TSLexer *lexer) {
  //   lexer->result_symbol = STRING_FRAGMENT;
  //   for (bool has_content = false;; has_content = true) {
  //     lexer->mark_end(lexer);
  //     switch (lexer->lookahead) {
  //     case '"':
  //     case '\\':
  //       return has_content;
  //     case '$':
  //       advance(lexer);
  //       if (lexer->lookahead == '{') {
  //         return has_content;
  //       } else if (lexer->lookahead != '"' && lexer->lookahead != '\\') {
  //         advance(lexer);
  //       }
  //       break;
  //     case '\0':
  //       return false;
  //     default:
  //       advance(lexer);
  //     }
  //   }
  // }
  a.label('string_fragment').const_(R_HAS, 0);
  a.label('sf_loop').markEnd();
  a.ifChar(CH('"'), 'sf_return');
  a.ifChar(CH('\\'), 'sf_return');
  a.ifChar(CH('$'), 'sf_dollar');
  a.ifChar(0, 'fail');
  a.advance();
  a.label('sf_next').const_(R_HAS, 1).jmp('sf_loop');
  a.label('sf_dollar').advance();
  a.ifChar(CH('{'), 'sf_return');
  a.ifChar(CH('"'), 'sf_next');
  a.ifChar(CH('\\'), 'sf_next');
  a.advance().jmp('sf_next');
  a.label('sf_return').ifCmpI('eq', R_HAS, 0, 'fail');
  a.emit(STRING_FRAGMENT);

  // else if (valid_symbols[INDENTED_STRING_FRAGMENT]) {
  //   if (lexer->lookahead == '\'') {
  //     lexer->mark_end(lexer);
  //     advance(lexer);
  //     if (lexer->lookahead == '\'') {
  //       return scan_indented_dollar_escape(lexer);
  //     }
  //   }
  //   return scan_indented_string_fragment(lexer);
  // }
  a.label('indented');
  a.ifNValid(INDENTED_STRING_FRAGMENT, 'path_fragment');
  a.ifNChar(CH('\''), 'indented_fragment');
  a.markEnd().advance();
  a.ifNChar(CH('\''), 'indented_fragment');

  // static bool scan_indented_dollar_escape(TSLexer *lexer) {
  //   lexer->result_symbol = INDENTED_DOLLAR_ESCAPE;
  //   advance(lexer);
  //   lexer->mark_end(lexer);
  //   if (lexer->lookahead == '$') {
  //     return true;
  //   } else {
  //     if (lexer->lookahead == '\\') {
  //       advance(lexer);
  //       if (lexer->lookahead == '$') {
  //         lexer->mark_end(lexer);
  //         return true;
  //       }
  //     }
  //     return false;
  //   }
  // }
  a.advance().markEnd();
  a.ifChar(CH('$'), 'ide_emit');
  a.ifNChar(CH('\\'), 'fail');
  a.advance();
  a.ifNChar(CH('$'), 'fail');
  a.markEnd();
  a.label('ide_emit').emit(INDENTED_DOLLAR_ESCAPE);

  // static bool scan_indented_string_fragment(TSLexer *lexer) {
  //   lexer->result_symbol = INDENTED_STRING_FRAGMENT;
  //   for (bool has_content = false;; has_content = true) {
  //     lexer->mark_end(lexer);
  //     switch (lexer->lookahead) {
  //     case '$':
  //       advance(lexer);
  //       if (lexer->lookahead == '{') {
  //         return has_content;
  //       } else if (lexer->lookahead != '\'') {
  //         advance(lexer);
  //       }
  //       break;
  //     case '\'':
  //       advance(lexer);
  //       if (lexer->lookahead == '\'') {
  //         return has_content;
  //       }
  //       break;
  //     case '\0':
  //       return false;
  //     default:
  //       advance(lexer);
  //     }
  //   }
  // }
  a.label('indented_fragment').const_(R_HAS, 0);
  a.label('isf_loop').markEnd();
  a.ifChar(CH('$'), 'isf_dollar');
  a.ifChar(CH('\''), 'isf_quote');
  a.ifChar(0, 'fail');
  a.advance();
  a.label('isf_next').const_(R_HAS, 1).jmp('isf_loop');
  a.label('isf_dollar').advance();
  a.ifChar(CH('{'), 'isf_return');
  a.ifChar(CH('\''), 'isf_next');
  a.advance().jmp('isf_next');
  a.label('isf_quote').advance();
  a.ifChar(CH('\''), 'isf_return');
  a.jmp('isf_next');
  a.label('isf_return').ifCmpI('eq', R_HAS, 0, 'fail');
  a.emit(INDENTED_STRING_FRAGMENT);

  // else if (valid_symbols[PATH_FRAGMENT] && is_path_char(lexer->lookahead)) {
  //   return scan_path_fragment(lexer);
  // }
  //
  // static bool scan_path_fragment(TSLexer *lexer) {
  //   lexer->result_symbol = PATH_FRAGMENT;
  //   for (bool has_content = false;; has_content = true) {
  //     lexer->mark_end(lexer);
  //     if (!is_path_char(lexer->lookahead)) {
  //       return has_content;
  //     }
  //     advance(lexer);
  //   }
  // }
  a.label('path_fragment');
  a.ifNValid(PATH_FRAGMENT, 'path_start');
  a.ifNClass(C_PATH, 'path_start');
  a.const_(R_HAS, 0);
  a.label('pf_loop').markEnd();
  a.ifNClass(C_PATH, 'pf_return');
  a.advance().const_(R_HAS, 1).jmp('pf_loop');
  a.label('pf_return').ifCmpI('eq', R_HAS, 0, 'fail');
  a.emit(PATH_FRAGMENT);

  // else if (valid_symbols[PATH_START]) {
  //   return scan_path_start(lexer);
  // }
  // return false;
  //
  // static bool scan_path_start(TSLexer *lexer) {
  //   lexer->result_symbol = PATH_START;
  //   bool have_sep = false;
  //   bool have_after_sep = false;
  //   int32_t c = lexer->lookahead;
  //   while (c == ' ' || c == '\n' || c == '\r' || c == '\t') {
  //     skip(lexer);
  //     c = lexer->lookahead;
  //   }
  //   while (true) {
  //     lexer->mark_end(lexer);
  //     c = lexer->lookahead;
  //     if (c == '/') {
  //       have_sep = true;
  //     } else if (is_path_char(c)) {
  //       if (have_sep) {
  //         have_after_sep = true;
  //       }
  //     } else if (c == '$') {
  //       return have_sep;
  //     } else {
  //       return have_after_sep;
  //     }
  //     advance(lexer);
  //   }
  // }
  a.label('path_start');
  a.ifNValid(PATH_START, 'fail');
  a.const_(R_SEP, 0).const_(R_AFTER, 0);
  a.label('ps_blank').ifNClass(C_BLANK, 'ps_loop');
  a.skip().jmp('ps_blank');
  a.label('ps_loop').markEnd();
  a.ifChar(CH('/'), 'ps_sep');
  a.ifClass(C_PATH, 'ps_path');
  a.ifChar(CH('$'), 'ps_dollar');
  a.ifCmpI('eq', R_AFTER, 0, 'fail');
  a.emit(PATH_START);
  a.label('ps_sep').const_(R_SEP, 1).advance().jmp('ps_loop');
  a.label('ps_path').ifCmpI('eq', R_SEP, 0, 'ps_advance');
  a.const_(R_AFTER, 1);
  a.label('ps_advance').advance().jmp('ps_loop');
  a.label('ps_dollar').ifCmpI('eq', R_SEP, 0, 'fail');
  a.emit(PATH_START);

  a.label('fail').fail();

  return {
    entry: 0,
    regPersist: 0,
    stacks: [],
    stackInit: [],
    classes: [
      // [0-9a-zA-Z] - + _ . /
      [CH('+'), CH('+'), CH('-'), CH('9'), CH('A'), CH('Z'), CH('_'), CH('_'),
       CH('a'), CH('z')],
      [CH('\t'), CH('\n'), CH('\r'), CH('\r'), CH(' '), CH(' ')],
    ],
    maps: [],
    strings: [],
    validSets: [],
    jumpTable: [],
    code: a.build(),
  };
}

module.exports = { build };
