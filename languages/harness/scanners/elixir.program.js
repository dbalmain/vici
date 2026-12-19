// tree-sitter-elixir 0.3.5's 638-line scanner, hand-compiled to scanner-VM
// bytecode. The upstream C appears beside its instruction sequences.
//
// The scanner keeps no state (create returns NULL, serialize writes nothing),
// so nothing persists.
//
// Upstream's scan_quoted_content runs from a table of twenty
// QuotedContentInfo rows. The port keeps one copy of the loop and loads a
// row's fields into registers, where Julia's port copies its loop per call
// site: the twenty rows differ only in data.
//
// A function that sets result_symbol and then returns false leaves the
// symbol set; the scan still fails, so the port simply fails.
'use strict';
const { Asm } = require('../../spike/scanner-vm/asm.js');

// enum TokenType
const QUOTED_CONTENT_I_SINGLE = 0;
const QUOTED_CONTENT_I_DOUBLE = 1;
const QUOTED_CONTENT_SLASH = 19;
const NEWLINE_BEFORE_DO = 20;
const NEWLINE_BEFORE_BINARY_OPERATOR = 21;
const NEWLINE_BEFORE_COMMENT = 22;
const BEFORE_UNARY_OPERATOR = 23;
const NOT_IN = 24;
const QUOTED_ATOM_START = 25;

const R_SKIPPED = 0;                      // scan's skipped_whitespace
const R_HAS = 1;                          // scan_quoted_content's has_content
const R_NL = 2;                           // ... its newline
const R_LEN = 3;                          // ... its length
const R_LA = 4;                           // lexer->lookahead, for comparisons
const R_SYM = 5;                          // info->token_type
const R_END = 6;                          // info->end_delimiter
const R_DLEN = 7;                         // info->delimiter_length
const R_INTERP = 8;                       // info->supports_interpol

const CH = (c) => c.codePointAt(0);
const one = (c) => [CH(c), CH(c)];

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

// is_whitespace: ' ', '\t', '\n', '\r'
const C_WS = 0;
// is_inline_whitespace: ' ', '\t'
const C_INLINE = 1;
// is_newline: '\n', '\r'
const C_NEWLINE = 2;
// is_digit
const C_DIGIT = 3;
// is_token_end: token_terminators[] or is_whitespace
const C_TOKEN_END = 4;

const WS = union(one(' '), one('\t'), one('\n'), one('\r'));
const TERMINATORS = '@.+-^-*/<>|~=&\\%{}[]()"\',;#';
const TOKEN_END = union(WS, ...[...TERMINATORS].map(one));

// const QuotedContentInfo quoted_content_infos[] = {
//     {QUOTED_CONTENT_I_SINGLE,         true,  '\'', 1},
//     ...
//     {QUOTED_CONTENT_SLASH,            false, '/',  1},
// };
// Rows 0-9 support interpolation and rows 10-19 repeat their delimiters
// without it; the token type is the row index.
const DELIMITERS = [["'", 1], ['"', 1], ["'", 3], ['"', 3], [')', 1], ['}', 1], [']', 1], ['>', 1], ['|', 1], ['/', 1]];
const INFOS = [true, false].flatMap((interp) => DELIMITERS.map(([c, n]) => [c, n, interp]));

// static bool check_operator_end(TSLexer *lexer) {
//   // Keyword
//   if (lexer->lookahead == ':') {
//     return !check_keyword_end(lexer);
//   }
//   while (is_inline_whitespace(lexer->lookahead)) {
//     advance(lexer);
//   }
//   // Operator identifier with arity
//   if (lexer->lookahead == '/') {
//     advance(lexer);
//     while (is_whitespace(lexer->lookahead)) {
//       advance(lexer);
//     }
//     if (is_digit(lexer->lookahead)) {
//       return false;
//     }
//   }
//   return true;
// }
//
// static inline bool check_keyword_end(TSLexer *lexer) {
//   if (lexer->lookahead == ':') {
//     advance(lexer);
//     return is_whitespace(lexer->lookahead);
//   }
//   return false;
// }
//
// Only scan_newline calls it, always as `result_symbol =
// NEWLINE_BEFORE_BINARY_OPERATOR; return check_operator_end(lexer)`, so it is
// compiled as that tail: `op_end` emits or fails.
function operatorEnd(a) {
  a.label('op_end').ifNChar(CH(':'), 'op_inline');
  a.advance().ifClass(C_WS, 'fail').emit(NEWLINE_BEFORE_BINARY_OPERATOR);
  a.label('op_inline').ifNClass(C_INLINE, 'op_slash').advance().jmp('op_inline');
  a.label('op_slash').ifNChar(CH('/'), 'op_true').advance();
  a.label('op_ws').ifNClass(C_WS, 'op_digit').advance().jmp('op_ws');
  a.label('op_digit').ifClass(C_DIGIT, 'fail');
  a.label('op_true').emit(NEWLINE_BEFORE_BINARY_OPERATOR);
}

// The `if (lexer->lookahead == X) { advance(lexer); ... }` chains below
// spell a word one character at a time and give up at the first mismatch.
function spell(a, word) {
  for (const c of word) a.ifNChar(CH(c), 'fail').advance();
}

function build() {
  const a = new Asm();

  // static inline int8_t find_quoted_token_info(const bool *valid_symbols) {
  //   if (valid_symbols[QUOTED_CONTENT_I_SINGLE] &&
  //       valid_symbols[QUOTED_CONTENT_I_DOUBLE]) {
  //     return -1;
  //   }
  //   for (uint8_t i = 0; i < quoted_content_infos_length; i++) {
  //     if (valid_symbols[quoted_content_infos[i].token_type]) {
  //       return i;
  //     }
  //   }
  //   return -1;
  // }
  a.label('entry');
  a.ifNValid(QUOTED_CONTENT_I_SINGLE, 'find');
  a.ifValid(QUOTED_CONTENT_I_DOUBLE, 'outside');
  a.label('find');
  for (let i = 0; i <= QUOTED_CONTENT_SLASH; i++) a.ifValid(i, `info${i}`);
  a.jmp('outside');
  INFOS.forEach(([c, n, interp], i) => {
    a.label(`info${i}`).const_(R_SYM, i).const_(R_END, CH(c)).const_(R_DLEN, n);
    a.const_(R_INTERP, interp ? 1 : 0).jmp('quoted');
  });

  // static bool scan_quoted_content(TSLexer *lexer, const QuotedContentInfo *info) {
  //   lexer->result_symbol = info->token_type;
  //   bool is_heredoc = (info->delimiter_length == 3);
  //   for (bool has_content = false; true; has_content = true) {
  //     bool newline = false;
  //     if (is_newline(lexer->lookahead)) {
  //       advance(lexer);
  //       has_content = true;
  //       newline = true;
  //       while (is_whitespace(lexer->lookahead)) {
  //         advance(lexer);
  //       }
  //     }
  //     lexer->mark_end(lexer);
  a.label('quoted').const_(R_HAS, 0);
  a.label('q_loop').const_(R_NL, 0);
  a.ifNClass(C_NEWLINE, 'q_mark').advance().const_(R_HAS, 1).const_(R_NL, 1);
  a.label('q_ws').ifNClass(C_WS, 'q_mark').advance().jmp('q_ws');
  a.label('q_mark').markEnd();
  //     if (lexer->lookahead == info->end_delimiter) {
  //       uint8_t length = 1;
  //       while (length < info->delimiter_length) {
  //         advance(lexer);
  //         if (lexer->lookahead == info->end_delimiter) {
  //           length++;
  //         } else {
  //           break;
  //         }
  //       }
  //       if (length == info->delimiter_length && (!is_heredoc || newline)) {
  //         return has_content;
  //       }
  a.lookahead(R_LA).ifCmp('ne', R_LA, R_END, 'q_hash');
  a.const_(R_LEN, 1);
  a.label('q_delim').ifCmp('ge', R_LEN, R_DLEN, 'q_whole');
  a.advance().lookahead(R_LA).ifCmp('ne', R_LA, R_END, 'q_whole');
  a.alui('add', R_LEN, 1).jmp('q_delim');
  a.label('q_whole').ifCmp('ne', R_LEN, R_DLEN, 'q_next');
  a.ifCmpI('ne', R_DLEN, 3, 'q_return');
  a.ifCmpI('ne', R_NL, 0, 'q_return');
  a.jmp('q_next');
  //     } else {
  //       if (lexer->lookahead == '#') {
  //         advance(lexer);
  //         if (info->supports_interpol && lexer->lookahead == '{') {
  //           return has_content;
  //         }
  a.label('q_hash').ifNChar(CH('#'), 'q_escape').advance();
  a.ifCmpI('eq', R_INTERP, 0, 'q_next');
  a.ifChar(CH('{'), 'q_return');
  a.jmp('q_next');
  //       } else if (lexer->lookahead == '\\') {
  //         advance(lexer);
  //         if (is_heredoc && lexer->lookahead == '\n') {
  //           // We need to know about the newline to correctly recognise
  //           // heredoc end delimiter, so we intentionally ignore
  //           // escaping
  //         } else if (info->supports_interpol ||
  //                    lexer->lookahead == info->end_delimiter) {
  //           return has_content;
  //         }
  a.label('q_escape').ifNChar(CH('\\'), 'q_nul').advance();
  a.ifCmpI('ne', R_DLEN, 3, 'q_escaped');
  a.ifChar(CH('\n'), 'q_next');
  a.label('q_escaped').ifCmpI('ne', R_INTERP, 0, 'q_return');
  a.lookahead(R_LA).ifCmp('eq', R_LA, R_END, 'q_return');
  a.jmp('q_next');
  //       } else if (lexer->lookahead == '\0') {
  //         return has_content;
  //       } else {
  //         advance(lexer);
  //       }
  //     }
  //   }
  //   return false;
  // }
  a.label('q_nul').ifChar(0, 'q_return').advance();
  a.label('q_next').const_(R_HAS, 1).jmp('q_loop');
  a.label('q_return').ifCmpI('eq', R_HAS, 0, 'fail').emitR(R_SYM);

  // bool skipped_whitespace = false;
  // while (is_inline_whitespace(lexer->lookahead)) {
  //   skipped_whitespace = true;
  //   skip(lexer);
  // }
  a.label('outside').const_(R_SKIPPED, 0);
  a.label('skip').ifNClass(C_INLINE, 'newline').skip().const_(R_SKIPPED, 1).jmp('skip');

  // if (is_newline(lexer->lookahead) &&
  //     (valid_symbols[NEWLINE_BEFORE_DO] ||
  //      valid_symbols[NEWLINE_BEFORE_BINARY_OPERATOR] ||
  //      valid_symbols[NEWLINE_BEFORE_COMMENT])) {
  //   return scan_newline(lexer, valid_symbols);
  // }
  a.label('newline').ifNClass(C_NEWLINE, 'plus');
  a.ifValid(NEWLINE_BEFORE_DO, 'scan_newline');
  a.ifValid(NEWLINE_BEFORE_BINARY_OPERATOR, 'scan_newline');
  a.ifValid(NEWLINE_BEFORE_COMMENT, 'scan_newline');

  // if (lexer->lookahead == '+') {
  //   if (skipped_whitespace && valid_symbols[BEFORE_UNARY_OPERATOR]) {
  //     lexer->mark_end(lexer);
  //     advance(lexer);
  //     if (lexer->lookahead == '+' || lexer->lookahead == ':' ||
  //         lexer->lookahead == '/') {
  //       return false;
  //     }
  //     if (is_whitespace(lexer->lookahead)) {
  //       return false;
  //     }
  //     lexer->result_symbol = BEFORE_UNARY_OPERATOR;
  //     return true;
  //   }
  // } else if (lexer->lookahead == '-') {
  //   ... the same, with '-', '>', ':' and '/' refused
  a.label('plus').ifNChar(CH('+'), 'minus');
  a.ifCmpI('eq', R_SKIPPED, 0, 'fail').ifNValid(BEFORE_UNARY_OPERATOR, 'fail');
  a.markEnd().advance();
  for (const c of '+:/') a.ifChar(CH(c), 'fail');
  a.ifClass(C_WS, 'fail').emit(BEFORE_UNARY_OPERATOR);
  a.label('minus').ifNChar(CH('-'), 'not_in');
  a.ifCmpI('eq', R_SKIPPED, 0, 'fail').ifNValid(BEFORE_UNARY_OPERATOR, 'fail');
  a.markEnd().advance();
  for (const c of '->:/') a.ifChar(CH(c), 'fail');
  a.ifClass(C_WS, 'fail').emit(BEFORE_UNARY_OPERATOR);

  // } else if (lexer->lookahead == 'n') {
  //   if (valid_symbols[NOT_IN]) {
  //     lexer->result_symbol = NOT_IN;
  //     advance(lexer);
  //     if (lexer->lookahead == 'o') {
  //       advance(lexer);
  //       if (lexer->lookahead == 't') {
  //         advance(lexer);
  //         while (is_inline_whitespace(lexer->lookahead)) {
  //           advance(lexer);
  //         }
  //         if (lexer->lookahead == 'i') {
  //           advance(lexer);
  //           if (lexer->lookahead == 'n') {
  //             advance(lexer);
  //             return is_token_end(lexer->lookahead);
  //           }
  //         }
  //       }
  //     }
  //   }
  a.label('not_in').ifNChar(CH('n'), 'atom');
  a.ifNValid(NOT_IN, 'fail').advance();
  spell(a, 'ot');
  a.label('not_in_ws').ifNClass(C_INLINE, 'not_in_in').advance().jmp('not_in_ws');
  a.label('not_in_in');
  spell(a, 'in');
  a.ifNClass(C_TOKEN_END, 'fail').emit(NOT_IN);

  // } else if (lexer->lookahead == ':') {
  //   if (valid_symbols[QUOTED_ATOM_START]) {
  //     advance(lexer);
  //     lexer->mark_end(lexer);
  //     lexer->result_symbol = QUOTED_ATOM_START;
  //     if (lexer->lookahead == '"' || lexer->lookahead == '\'') {
  //       return true;
  //     }
  //   }
  // }
  // return false;
  a.label('atom').ifNChar(CH(':'), 'fail');
  a.ifNValid(QUOTED_ATOM_START, 'fail').advance().markEnd();
  a.ifChar(CH('"'), 'atom_yes').ifChar(CH("'"), 'atom_yes');
  a.label('fail').fail();
  a.label('atom_yes').emit(QUOTED_ATOM_START);

  // static bool scan_newline(TSLexer *lexer, const bool *valid_symbols) {
  //   advance(lexer);
  //   while (is_whitespace(lexer->lookahead)) {
  //     advance(lexer);
  //   }
  //   lexer->mark_end(lexer);
  //   if (lexer->lookahead == '#') {
  //     lexer->result_symbol = NEWLINE_BEFORE_COMMENT;
  //     return true;
  //   }
  //   if (lexer->lookahead == 'd' && valid_symbols[NEWLINE_BEFORE_DO]) {
  //     lexer->result_symbol = NEWLINE_BEFORE_DO;
  //     advance(lexer);
  //     if (lexer->lookahead == 'o') {
  //       advance(lexer);
  //       return is_token_end(lexer->lookahead);
  //     }
  //     return false;
  //   }
  //   if (valid_symbols[NEWLINE_BEFORE_BINARY_OPERATOR]) {
  //     lexer->result_symbol = NEWLINE_BEFORE_BINARY_OPERATOR;
  a.label('scan_newline').advance();
  a.label('nl_ws').ifNClass(C_WS, 'nl_mark').advance().jmp('nl_ws');
  a.label('nl_mark').markEnd();
  a.ifNChar(CH('#'), 'nl_do').emit(NEWLINE_BEFORE_COMMENT);
  a.label('nl_do').ifNChar(CH('d'), 'nl_op').ifNValid(NEWLINE_BEFORE_DO, 'nl_op');
  a.advance();
  spell(a, 'o');
  a.ifNClass(C_TOKEN_END, 'fail').emit(NEWLINE_BEFORE_DO);
  a.label('nl_op').ifNValid(NEWLINE_BEFORE_BINARY_OPERATOR, 'fail');

  // Each operator branch dispatches on its first character, advances, and
  // ends in one of three ways: `return check_operator_end(lexer)` (op_end),
  // advance then that (adv_op_end), or `return false` (fail). A branch whose
  // inner `if` misses falls out of the chain to the final `return false`.
  // Word operators end `return is_token_end(lexer->lookahead) &&
  // check_operator_end(lexer)` (word_end).
  const branch = (c, next) => a.label(`op_${CH(c)}`).ifNChar(CH(c), next).advance();
  const firsts = '&=:+-<>^!~|*/.\\waoin';
  const nextOf = (c) => {
    const i = firsts.indexOf(c);
    return i + 1 < firsts.length ? `op_${CH(firsts[i + 1])}` : 'fail';
  };

  //     // &&, &&&
  //     if (lexer->lookahead == '&') { advance;
  //       if (lookahead == '&') { advance;
  //         if (lookahead == '&') { advance; return check_operator_end; }
  //         else return check_operator_end;
  //       }
  branch('&', nextOf('&')).ifNChar(CH('&'), 'fail').advance();
  a.ifChar(CH('&'), 'adv_op_end').jmp('op_end');

  //     // =, ==, ===, =~, =>
  //     } else if (lookahead == '=') { advance;
  //       if (lookahead == '=') { advance;
  //         if (lookahead == '=') { advance; return check_operator_end; }
  //         else return check_operator_end;
  //       } else if (lookahead == '~') { advance; return check_operator_end; }
  //       else if (lookahead == '>') { advance; return check_operator_end; }
  //       else return check_operator_end;
  branch('=', nextOf('='));
  a.ifChar(CH('~'), 'adv_op_end').ifChar(CH('>'), 'adv_op_end');
  a.ifNChar(CH('='), 'op_end').advance();
  a.ifChar(CH('='), 'adv_op_end').jmp('op_end');

  //     // ::
  //     } else if (lookahead == ':') { advance;
  //       if (lookahead == ':') { advance;
  //         // Ignore ::: atom
  //         if (lookahead == ':') return false;
  //         return check_operator_end;
  //       }
  branch(':', nextOf(':')).ifNChar(CH(':'), 'fail').advance();
  a.ifChar(CH(':'), 'fail').jmp('op_end');

  //     // ++, +++
  //     } else if (lookahead == '+') { advance;
  //       if (lookahead == '+') { advance;
  //         if (lookahead == '+') { advance; return check_operator_end; }
  //         else return check_operator_end;
  //       }
  branch('+', nextOf('+')).ifNChar(CH('+'), 'fail').advance();
  a.ifChar(CH('+'), 'adv_op_end').jmp('op_end');

  //     // --, ---, ->
  //     } else if (lookahead == '-') { advance;
  //       if (lookahead == '-') { advance;
  //         if (lookahead == '-') { advance; return check_operator_end; }
  //         else return check_operator_end;
  //       } else if (lookahead == '>') { advance; return check_operator_end; }
  branch('-', nextOf('-')).ifChar(CH('>'), 'adv_op_end');
  a.ifNChar(CH('-'), 'fail').advance();
  a.ifChar(CH('-'), 'adv_op_end').jmp('op_end');

  //     // <, <=, <-, <>, <~, <~>, <|>, <<<, <<~
  //     } else if (lookahead == '<') { advance;
  //       if (lookahead == '=' || lookahead == '-' || lookahead == '>') {
  //         advance; return check_operator_end;
  //       } else if (lookahead == '~') { advance;
  //         if (lookahead == '>') { advance; return check_operator_end; }
  //         else return check_operator_end;
  //       } else if (lookahead == '|') { advance;
  //         if (lookahead == '>') { advance; return check_operator_end; }
  //       } else if (lookahead == '<') { advance;
  //         if (lookahead == '<' || lookahead == '~') { advance; return check_operator_end; }
  //       } else return check_operator_end;
  branch('<', nextOf('<'));
  for (const c of '=->') a.ifChar(CH(c), 'adv_op_end');
  a.ifChar(CH('~'), 'lt_tilde').ifChar(CH('|'), 'lt_bar').ifChar(CH('<'), 'lt_lt');
  a.jmp('op_end');
  a.label('lt_tilde').advance().ifChar(CH('>'), 'adv_op_end').jmp('op_end');
  a.label('lt_bar').advance().ifChar(CH('>'), 'adv_op_end').jmp('fail');
  a.label('lt_lt').advance().ifChar(CH('<'), 'adv_op_end').ifChar(CH('~'), 'adv_op_end');
  a.jmp('fail');

  //     // >, >=, >>>
  //     } else if (lookahead == '>') { advance;
  //       if (lookahead == '=') { advance; return check_operator_end; }
  //       else if (lookahead == '>') { advance;
  //         if (lookahead == '>') { advance; return check_operator_end; }
  //       } else return check_operator_end;
  branch('>', nextOf('>')).ifChar(CH('='), 'adv_op_end');
  a.ifNChar(CH('>'), 'op_end').advance();
  a.ifChar(CH('>'), 'adv_op_end').jmp('fail');

  //     // ^^^
  //     } else if (lookahead == '^') { advance;
  //       if (lookahead == '^') { advance;
  //         if (lookahead == '^') { advance; return check_operator_end; }
  //       }
  branch('^', nextOf('^'));
  spell(a, '^');
  a.ifChar(CH('^'), 'adv_op_end').jmp('fail');

  //     // !=, !==
  //     } else if (lookahead == '!') { advance;
  //       if (lookahead == '=') { advance;
  //         if (lookahead == '=') { advance; return check_operator_end; }
  //         else return check_operator_end;
  //       }
  branch('!', nextOf('!'));
  spell(a, '=');
  a.ifChar(CH('='), 'adv_op_end').jmp('op_end');

  //     // ~>, ~>>
  //     } else if (lookahead == '~') { advance;
  //       if (lookahead == '>') { advance;
  //         if (lookahead == '>') { advance; return check_operator_end; }
  //         else return check_operator_end;
  //       }
  branch('~', nextOf('~'));
  spell(a, '>');
  a.ifChar(CH('>'), 'adv_op_end').jmp('op_end');

  //     // |, ||, |||, |>
  //     } else if (lookahead == '|') { advance;
  //       if (lookahead == '|') { advance;
  //         if (lookahead == '|') { advance; return check_operator_end; }
  //         else return check_operator_end;
  //       } else if (lookahead == '>') { advance; return check_operator_end; }
  //       else return check_operator_end;
  branch('|', nextOf('|')).ifChar(CH('>'), 'adv_op_end');
  a.ifNChar(CH('|'), 'op_end').advance();
  a.ifChar(CH('|'), 'adv_op_end').jmp('op_end');

  //     // *, **
  //     } else if (lookahead == '*') { advance;
  //       if (lookahead == '*') { advance; return check_operator_end; }
  //       else return check_operator_end;
  //     // / //
  //     } else if (lookahead == '/') { ... the same with '/'
  branch('*', nextOf('*')).ifChar(CH('*'), 'adv_op_end').jmp('op_end');
  branch('/', nextOf('/')).ifChar(CH('/'), 'adv_op_end').jmp('op_end');

  //     // ., ..
  //     } else if (lookahead == '.') { advance;
  //       if (lookahead == '.') { advance;
  //         // Ignore ... identifier
  //         if (lookahead == '.') return false;
  //         return check_operator_end;
  //       } else return check_operator_end;
  branch('.', nextOf('.')).ifNChar(CH('.'), 'op_end').advance();
  a.ifChar(CH('.'), 'fail').jmp('op_end');

  //     // double slash
  //     } else if (lookahead == '\\') { advance;
  //       if (lookahead == '\\') { advance; return check_operator_end; }
  branch('\\', nextOf('\\')).ifChar(CH('\\'), 'adv_op_end').jmp('fail');

  //     // when, and, or, in
  //     } else if (lookahead == 'w') { advance; 'h' 'e' 'n' each advanced;
  //       return is_token_end(lexer->lookahead) && check_operator_end(lexer);
  for (const word of ['when', 'and', 'or', 'in']) {
    branch(word[0], nextOf(word[0]));
    spell(a, word.slice(1));
    a.jmp('word_end');
  }

  //     // not in
  //     } else if (lookahead == 'n') { advance; 'o' 't' each advanced;
  //       while (is_inline_whitespace(lexer->lookahead)) advance(lexer);
  //       'i' 'n' each advanced;
  //       return is_token_end(lexer->lookahead) && check_operator_end(lexer);
  //     }
  //   }
  //   return false;
  // }
  branch('n', nextOf('n'));
  spell(a, 'ot');
  a.label('nl_not_ws').ifNClass(C_INLINE, 'nl_not_in').advance().jmp('nl_not_ws');
  a.label('nl_not_in');
  spell(a, 'in');
  a.label('word_end').ifNClass(C_TOKEN_END, 'fail').jmp('op_end');

  a.label('adv_op_end').advance();
  operatorEnd(a);

  return {
    entry: 0,
    regPersist: 0,
    stacks: [],
    stackInit: [],
    classes: [WS, union(one(' '), one('\t')), union(one('\n'), one('\r')), [CH('0'), CH('9')], TOKEN_END],
    maps: [],
    strings: [],
    validSets: [],
    jumpTable: [],
    code: a.build(),
  };
}

module.exports = { build };
