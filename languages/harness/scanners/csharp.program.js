// tree-sitter-c-sharp 0.24.0's scanner, hand-compiled to scanner-VM bytecode.
// The upstream C appears beside its instruction sequences for review.
//
// The standalone raw-string quote count is a persistent register. Nested
// interpolations use one persistent stack. Each entry stores string_type in
// bits 0–2 and the dollar, quote and open-brace counts in the next three
// bytes. All four fields survive a round trip in stack order. Sign-extending
// bit 26 keeps each entry within four SLEB128 bytes, so all depths upstream
// serializes (0 through 255) fit in the VM's 1024-byte limit. At depth 256
// upstream returns a zero-length state; the VM retains as much as fits.
//
// Lambda and preprocessor probes keep no state. The lambda probe may inspect
// an entire parameter list while marking only the opening paren. A failed
// probe after that mark must end the scan. The identifier buffer holds the
// first nine low bytes, enough to distinguish every modifier from longer
// names without bounding the number of characters the scanner consumes.
'use strict';
const ctype = require('../ctype/wctype.utf8.json').classes;
const { Asm } = require('../../spike/scanner-vm/asm.js');

// enum TokenType
const OPT_SEMI = 0;
const INTERPOLATION_REGULAR_START = 1;
const INTERPOLATION_VERBATIM_START = 2;
const INTERPOLATION_RAW_START = 3;
const INTERPOLATION_START_QUOTE = 4;
const INTERPOLATION_END_QUOTE = 5;
const INTERPOLATION_OPEN_BRACE = 6;
const INTERPOLATION_CLOSE_BRACE = 7;
const INTERPOLATION_STRING_CONTENT = 8;
const RAW_STRING_START = 9;
const RAW_STRING_END = 10;
const RAW_STRING_CONTENT = 11;
const LAMBDA_PAREN_OPEN = 12;
const PREPROC_ELSE_IF_START = 13;

// enum StringType
const REGULAR = 1 << 0;
const VERBATIM = 1 << 1;
const RAW = 1 << 2;
const TYPE_MASK = REGULAR | VERBATIM | RAW;
const BYTE_MASK = 0xff;
const DOLLAR_SHIFT = 3;
const QUOTE_SHIFT = DOLLAR_SHIFT + 8;
const BRACE_SHIFT = QUOTE_SHIFT + 8;
const SIGN_SHIFT = 32 - (BRACE_SHIFT + 8);

const S_INTERPOLATIONS = 0;               // persistent: packed Interpolation frames
const R_RAW_QUOTES = 0;                   // persistent: Scanner.quote_count
const R_BRACES = 1;                       // scan's brace_advanced
const R_QUOTES = 2;                       // scan's quote_count, reused for quote_advanced
const R_ADVANCED = 3;                     // did_advance
const R_DOLLARS = 4;                      // dollar_advanced
const R_START = 5;                        // interpolation start result_symbol
const R_TYPE = 6;                         // current_interpolation->string_type, or new flags
const R_DEPTH = 7;                        // interpolation_stack.size
const R_FRAME = 8;                        // packed current_interpolation
const R_FRAME_DOLLARS = 9;                // current_interpolation->dollar_count
const R_FRAME_QUOTES = 10;                // current_interpolation->quote_count
const R_FRAME_BRACES = 11;                // current_interpolation->open_brace_count
const R_TMP = 12;                         // packed field / bit test scratch
const R_HARD_MODIFIER = 13;               // saw_hard_modifier
const R_EXPECT_ELEMENT = 14;              // expecting_element
const R_NAME_LENGTH = 15;                 // buffered length, capped at nine
const R_CHAR = 16;                        // current identifier character
const R_PREV = 17;                        // skip_ws_and_comments' block-comment prev

const C_SPACE = 0;                        // iswspace
const C_ID_START = 1;                     // is_id_start: '_' or iswalpha
const C_ID_CONTINUE = 2;                  // is_id_continue: '_' or iswalnum
const C_WS = 3;                           // ' ', '\t', '\r', '\n' in skip_ws_and_comments
const C_REGULAR_STOP = 4;                 // '\\', '\n', '"' in regular string content
const MODIFIERS = ['ref', 'out', 'in', 'readonly', 'scoped'];

const CH = (c) => c.codePointAt(0);
const one = (c) => [CH(c), CH(c)];
const bytes = (s) => Array.from(s, CH);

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

function build() {
  const a = new Asm();
  const incByte = (register) => a.alui('add', register, 1).alui('and', register, BYTE_MASK);
  const readFrameByte = (register, shift) =>
    a.mov(register, R_FRAME).alui('sar', register, shift).alui('and', register, BYTE_MASK);
  const writeFrameByte = (register, shift) => {
    a.alui('and', R_FRAME, ~(BYTE_MASK << shift));
    a.mov(R_TMP, register).alui('shl', R_TMP, shift).alu('or', R_FRAME, R_TMP);
    a.alui('shl', R_FRAME, SIGN_SHIFT).alui('sar', R_FRAME, SIGN_SHIFT);
    a.settop(S_INTERPOLATIONS, R_FRAME);
  };

  // uint8_t brace_advanced = 0;
  // uint8_t quote_count = 0;
  // bool did_advance = false;
  //
  // if (valid_symbols[LAMBDA_PAREN_OPEN]) {
  //     switch (scan_lambda_paren_open(lexer)) {
  //         case LAMBDA_SCAN_SUCCESS:
  //             return true;
  //         case LAMBDA_SCAN_FAILED_AFTER_PAREN:
  //             return false;
  //         case LAMBDA_SCAN_NO_PAREN:
  //             break;  // lexer untouched; fall through
  //     }
  // }
  a.label('entry');
  a.ifValid(LAMBDA_PAREN_OPEN, 'lambda_paren_open');

  // if (valid_symbols[PREPROC_ELSE_IF_START]) {
  //     if (scan_preproc_else_if_start(lexer)) return true;
  //     return false;
  // }
  a.label('preproc_check');
  a.ifValid(PREPROC_ELSE_IF_START, 'preproc_else_if_start');

  // if (valid_symbols[OPT_SEMI] && valid_symbols[INTERPOLATION_REGULAR_START]) {
  //     return false;
  // }
  // if (valid_symbols[OPT_SEMI]) {
  //     lexer->result_symbol = OPT_SEMI;
  //     if (lexer->lookahead == ';') {
  //         advance(lexer);
  //     }
  //     return true;
  // }
  a.ifNValid(OPT_SEMI, 'raw_start_check');
  a.ifValid(INTERPOLATION_REGULAR_START, 'fail');
  a.ifNChar(CH(';'), 'opt_semi');
  a.advance();
  a.label('opt_semi').emit(OPT_SEMI);

  // if (valid_symbols[RAW_STRING_START]) {
  //     while (iswspace(lexer->lookahead)) {
  //         skip(lexer);
  //     }
  //     if (lexer->lookahead == '"') {
  //         while (lexer->lookahead == '"') {
  //             advance(lexer);
  //             quote_count++;
  //         }
  //         if (quote_count >= 3) {
  //             lexer->result_symbol = RAW_STRING_START;
  //             scanner->quote_count = quote_count;
  //             return true;
  //         }
  //     }
  // }
  a.label('raw_start_check');
  a.ifNValid(RAW_STRING_START, 'raw_end_check');
  a.call('skip_space').call('count_quotes');
  a.ifCmpI('lt', R_QUOTES, 3, 'raw_end_check');
  a.mov(R_RAW_QUOTES, R_QUOTES).emit(RAW_STRING_START);

  // if (valid_symbols[RAW_STRING_END] && lexer->lookahead == '"') {
  //     while (lexer->lookahead == '"') {
  //         advance(lexer);
  //         quote_count++;
  //     }
  //     if (quote_count == scanner->quote_count) {
  //         lexer->result_symbol = RAW_STRING_END;
  //         scanner->quote_count = 0;
  //         return true;
  //     }
  //     did_advance = quote_count > 0;
  // }
  a.label('raw_end_check');
  a.ifNValid(RAW_STRING_END, 'raw_content_check');
  a.ifNChar(CH('"'), 'raw_content_check');
  a.call('count_quotes');
  a.ifCmp('ne', R_QUOTES, R_RAW_QUOTES, 'raw_end_mismatch');
  a.const_(R_RAW_QUOTES, 0).emit(RAW_STRING_END);
  a.label('raw_end_mismatch').mov(R_ADVANCED, R_QUOTES);

  // if (valid_symbols[RAW_STRING_CONTENT]) {
  //     while (lexer->lookahead) {
  //         if (lexer->lookahead == '"') {
  //             lexer->mark_end(lexer);
  //             quote_count = 0;
  //             while (lexer->lookahead == '"') {
  //                 advance(lexer);
  //                 quote_count++;
  //             }
  //             if (quote_count == scanner->quote_count) {
  //                 lexer->result_symbol = RAW_STRING_CONTENT;
  //                 return true;
  //             }
  //         }
  //         advance(lexer);
  //         did_advance = true;
  //     }
  //     lexer->mark_end(lexer);
  //     lexer->result_symbol = RAW_STRING_CONTENT;
  //     return true;
  // }
  a.label('raw_content_check');
  a.ifNValid(RAW_STRING_CONTENT, 'interpolation_start_check');
  a.label('raw_content').ifChar(0, 'raw_content_eof');
  a.ifNChar(CH('"'), 'raw_content_advance');
  a.markEnd().const_(R_QUOTES, 0).call('count_quotes');
  a.ifCmp('eq', R_QUOTES, R_RAW_QUOTES, 'emit_raw_content');
  a.label('raw_content_advance').advance().jmp('raw_content');
  a.label('raw_content_eof').markEnd();
  a.label('emit_raw_content').emit(RAW_STRING_CONTENT);

  // if (valid_symbols[INTERPOLATION_REGULAR_START] || valid_symbols[INTERPOLATION_VERBATIM_START] ||
  //     valid_symbols[INTERPOLATION_RAW_START]) {
  //     while (iswspace(lexer->lookahead)) {
  //         skip(lexer);
  //     }
  //     uint8_t dollar_advanced = 0;
  //     bool is_verbatim = false;
  //     if (lexer->lookahead == '@') {
  //         is_verbatim = true;
  //         advance(lexer);
  //     }
  //     while (lexer->lookahead == '$' && quote_count == 0) {
  //         advance(lexer);
  //         dollar_advanced++;
  //     }
  a.label('interpolation_start_check');
  a.ifValid(INTERPOLATION_REGULAR_START, 'interpolation_start');
  a.ifValid(INTERPOLATION_VERBATIM_START, 'interpolation_start');
  a.ifNValid(INTERPOLATION_RAW_START, 'load_interpolation');
  a.label('interpolation_start').call('skip_space');
  a.ifNChar(CH('@'), 'dollars_check');
  a.const_(R_TYPE, VERBATIM).advance();
  a.label('dollars_check');
  a.ifCmpI('ne', R_QUOTES, 0, 'load_interpolation');
  a.label('dollars').ifNChar(CH('$'), 'dollars_end');
  a.advance();
  incByte(R_DOLLARS);
  a.jmp('dollars');

  //     if (dollar_advanced > 0 && (lexer->lookahead == '"' || lexer->lookahead == '@')) {
  //         lexer->result_symbol = INTERPOLATION_REGULAR_START;
  //         Interpolation interpolation = {
  //             .dollar_count = dollar_advanced,
  //             .open_brace_count = 0,
  //             .quote_count = 0,
  //             .string_type = 0,
  //         };
  //         if (is_verbatim || lexer->lookahead == '@') {
  //             if (lexer->lookahead == '@') {
  //                 advance(lexer);
  //                 is_verbatim = true;
  //             }
  //             lexer->result_symbol = INTERPOLATION_VERBATIM_START;
  //             interpolation.string_type = VERBATIM;
  //         }
  a.label('dollars_end');
  a.ifCmpI('eq', R_DOLLARS, 0, 'load_interpolation');
  a.ifChar(CH('@'), 'verbatim_at');
  a.ifNChar(CH('"'), 'load_interpolation');
  a.ifCmpI('ne', R_TYPE, 0, 'verbatim_start');
  a.const_(R_START, INTERPOLATION_REGULAR_START).jmp('mark_start');
  a.label('verbatim_at').advance();
  a.label('verbatim_start');
  a.const_(R_TYPE, VERBATIM).const_(R_START, INTERPOLATION_VERBATIM_START);

  //         lexer->mark_end(lexer);
  //         advance(lexer);
  //         if (lexer->lookahead == '"' && !is_verbatim) {
  //             advance(lexer);
  //             if (lexer->lookahead == '"') {
  //                 lexer->result_symbol = INTERPOLATION_RAW_START;
  //                 interpolation.string_type |= RAW;
  //                 array_push(&scanner->interpolation_stack, interpolation);
  //             }
  //             // If we find 1 or 3 quotes, we push an interpolation.
  //             // If there's only two quotes, that's just an empty string
  //         } else {
  //             interpolation.string_type |= REGULAR;
  //             array_push(&scanner->interpolation_stack, interpolation);
  //         }
  //         return true;
  //     }
  // }
  a.label('mark_start').markEnd().advance();
  a.ifCmpI('ne', R_TYPE, 0, 'regular_start');
  a.ifNChar(CH('"'), 'regular_start');
  a.advance();
  a.ifNChar(CH('"'), 'emit_start');
  a.const_(R_START, INTERPOLATION_RAW_START).alui('or', R_TYPE, RAW).jmp('push_interpolation');
  a.label('regular_start').alui('or', R_TYPE, REGULAR);
  a.label('push_interpolation');
  a.mov(R_FRAME, R_DOLLARS).alui('shl', R_FRAME, DOLLAR_SHIFT).alu('or', R_FRAME, R_TYPE);
  a.push(S_INTERPOLATIONS, R_FRAME);
  a.label('emit_start').emitR(R_START);

  // All remaining cases have the same stack.size > 0 guard and use array_back.
  a.label('load_interpolation');
  a.len(S_INTERPOLATIONS, R_DEPTH).ifCmpI('eq', R_DEPTH, 0, 'fail');
  a.peek(S_INTERPOLATIONS, R_FRAME, 0);
  a.mov(R_TYPE, R_FRAME).alui('and', R_TYPE, TYPE_MASK);
  readFrameByte(R_FRAME_DOLLARS, DOLLAR_SHIFT);
  readFrameByte(R_FRAME_QUOTES, QUOTE_SHIFT);
  readFrameByte(R_FRAME_BRACES, BRACE_SHIFT);

  // if (valid_symbols[INTERPOLATION_START_QUOTE] && scanner->interpolation_stack.size > 0) {
  //     Interpolation *current_interpolation = array_back(&scanner->interpolation_stack);
  //     if (is_verbatim(current_interpolation) || is_regular(current_interpolation)) {
  //         if (lexer->lookahead == '"') {
  //             advance(lexer);
  //             current_interpolation->quote_count++;
  //         }
  //     } else {
  //         while (lexer->lookahead == '"') {
  //             advance(lexer);
  //             current_interpolation->quote_count++;
  //         }
  //     }
  //     lexer->result_symbol = INTERPOLATION_START_QUOTE;
  //     return current_interpolation->quote_count > 0;
  // }
  a.ifNValid(INTERPOLATION_START_QUOTE, 'interpolation_end_check');
  a.mov(R_QUOTES, R_FRAME_QUOTES);
  a.mov(R_TMP, R_TYPE).alui('and', R_TMP, VERBATIM | REGULAR);
  a.ifCmpI('eq', R_TMP, 0, 'interpolation_start_raw_quote');
  a.ifNChar(CH('"'), 'store_start_quote');
  a.advance();
  incByte(R_QUOTES);
  a.jmp('store_start_quote');
  a.label('interpolation_start_raw_quote').call('count_quotes');
  a.label('store_start_quote');
  writeFrameByte(R_QUOTES, QUOTE_SHIFT);
  a.emitIf(R_QUOTES, INTERPOLATION_START_QUOTE);

  // if (valid_symbols[INTERPOLATION_END_QUOTE] && scanner->interpolation_stack.size > 0) {
  //     Interpolation *current_interpolation = array_back(&scanner->interpolation_stack);
  //     if (is_raw(current_interpolation)) {
  //         while (lexer->lookahead == '"') {
  //             advance(lexer);
  //             quote_count++;
  //         }
  //         if (quote_count == current_interpolation->quote_count) {
  //             lexer->result_symbol = INTERPOLATION_END_QUOTE;
  //             array_pop(&scanner->interpolation_stack);
  //             return true;
  //         }
  //         did_advance = quote_count > 0;
  //     } else if (lexer->lookahead == '"') {
  //         advance(lexer);
  //         if (!is_verbatim(current_interpolation) || lexer->lookahead != '"') {
  //             lexer->result_symbol = INTERPOLATION_END_QUOTE;
  //             array_pop(&scanner->interpolation_stack);
  //             return true;
  //         }
  //         // `""` in a verbatim string is an escaped quote: both quotes are string content.
  //         advance(lexer);
  //         did_advance = true;
  //     }
  // }
  a.label('interpolation_end_check');
  a.ifNValid(INTERPOLATION_END_QUOTE, 'open_brace_check');
  a.mov(R_TMP, R_TYPE).alui('and', R_TMP, RAW);
  a.ifCmpI('eq', R_TMP, 0, 'interpolation_end_nonraw_quote');
  a.call('count_quotes');
  a.ifCmp('eq', R_QUOTES, R_FRAME_QUOTES, 'emit_end_quote');
  a.mov(R_ADVANCED, R_QUOTES).jmp('open_brace_check');
  a.label('interpolation_end_nonraw_quote');
  a.ifNChar(CH('"'), 'open_brace_check');
  a.advance();
  a.mov(R_TMP, R_TYPE).alui('and', R_TMP, VERBATIM);
  a.ifCmpI('eq', R_TMP, 0, 'emit_end_quote');
  a.ifNChar(CH('"'), 'emit_end_quote');
  a.advance().const_(R_ADVANCED, 1).jmp('open_brace_check');
  a.label('emit_end_quote').pop(S_INTERPOLATIONS, R_FRAME).emit(INTERPOLATION_END_QUOTE);

  // if (valid_symbols[INTERPOLATION_OPEN_BRACE] && scanner->interpolation_stack.size > 0 && !did_advance) {
  //     Interpolation *current_interpolation = array_back(&scanner->interpolation_stack);
  //     while (lexer->lookahead == '{' && brace_advanced < current_interpolation->dollar_count) {
  //         advance(lexer);
  //         brace_advanced++;
  //     }
  //     if (brace_advanced > 0 && brace_advanced == current_interpolation->dollar_count &&
  //         (brace_advanced == 0 || lexer->lookahead != '{')) {
  //         current_interpolation->open_brace_count = brace_advanced;
  //         lexer->result_symbol = INTERPOLATION_OPEN_BRACE;
  //         return true;
  //     }
  // }
  a.label('open_brace_check');
  a.ifCmpI('ne', R_ADVANCED, 0, 'content_check');
  a.ifNValid(INTERPOLATION_OPEN_BRACE, 'close_brace_check');
  a.label('open_braces');
  a.ifNChar(CH('{'), 'open_braces_end');
  a.ifCmp('ge', R_BRACES, R_FRAME_DOLLARS, 'open_braces_end');
  a.advance().alui('add', R_BRACES, 1);
  a.jmp('open_braces');
  a.label('open_braces_end');
  a.ifCmpI('eq', R_BRACES, 0, 'close_brace_check');
  a.ifCmp('ne', R_BRACES, R_FRAME_DOLLARS, 'close_brace_check');
  a.ifChar(CH('{'), 'close_brace_check');
  writeFrameByte(R_BRACES, BRACE_SHIFT);
  a.emit(INTERPOLATION_OPEN_BRACE);

  // if (valid_symbols[INTERPOLATION_CLOSE_BRACE] && scanner->interpolation_stack.size > 0 && !did_advance) {
  //     uint8_t brace_advanced = 0;
  //     Interpolation *current_interpolation = array_back(&scanner->interpolation_stack);
  //     while (iswspace(lexer->lookahead)) {
  //         advance(lexer);
  //     }
  //     while (lexer->lookahead == '}') {
  //         advance(lexer);
  //         brace_advanced++;
  //         if (brace_advanced == current_interpolation->open_brace_count) {
  //             current_interpolation->open_brace_count = 0;
  //             lexer->result_symbol = INTERPOLATION_CLOSE_BRACE;
  //             return true;
  //         }
  //     }
  //     return false;
  // }
  a.label('close_brace_check');
  a.ifNValid(INTERPOLATION_CLOSE_BRACE, 'content_check');
  a.const_(R_BRACES, 0);
  a.label('close_brace_space');
  a.ifNClass(C_SPACE, 'close_braces');
  a.advance().jmp('close_brace_space');
  a.label('close_braces').ifNChar(CH('}'), 'fail');
  a.advance();
  incByte(R_BRACES);
  a.ifCmp('ne', R_BRACES, R_FRAME_BRACES, 'close_braces');
  a.const_(R_BRACES, 0);
  writeFrameByte(R_BRACES, BRACE_SHIFT);
  a.emit(INTERPOLATION_CLOSE_BRACE);

  // if (valid_symbols[INTERPOLATION_STRING_CONTENT] && scanner->interpolation_stack.size > 0) {
  //     lexer->result_symbol = INTERPOLATION_STRING_CONTENT;
  //     Interpolation *current_interpolation = array_back(&scanner->interpolation_stack);
  //     while (lexer->lookahead) {
  //         if (is_raw(current_interpolation)) {
  //             if (lexer->lookahead == '"') {
  //                 lexer->mark_end(lexer);
  //                 advance(lexer);
  //                 if (lexer->lookahead == '"') {
  //                     advance(lexer);
  //                     uint8_t quote_advanced = 2;
  //                     while (lexer->lookahead == '"') {
  //                         quote_advanced++;
  //                         advance(lexer);
  //                     }
  //                     if (quote_advanced == current_interpolation->quote_count) {
  //                         return did_advance;
  //                     }
  //                 }
  //             }
  //             if (lexer->lookahead == '{') { ...open-brace probe... }
  //         }
  a.label('content_check');
  a.ifNValid(INTERPOLATION_STRING_CONTENT, 'fail');
  a.label('content').ifChar(0, 'content_eof');
  a.mov(R_TMP, R_TYPE).alui('and', R_TMP, RAW);
  a.ifCmpI('eq', R_TMP, 0, 'content_verbatim');
  a.ifNChar(CH('"'), 'content_raw_brace');
  a.markEnd().advance();
  a.ifNChar(CH('"'), 'content_raw_brace');
  a.advance().const_(R_QUOTES, 2);
  a.label('content_raw_quotes').ifNChar(CH('"'), 'content_raw_quotes_end');
  incByte(R_QUOTES);
  a.advance().jmp('content_raw_quotes');
  a.label('content_raw_quotes_end');
  a.ifCmp('eq', R_QUOTES, R_FRAME_QUOTES, 'content_done');
  a.label('content_raw_brace');
  a.ifNChar(CH('{'), 'content_tail');
  a.call('content_brace_probe');
  a.ifCmpI('ne', R_TMP, 0, 'content_done');
  a.jmp('content_tail');

  //         else if (is_verbatim(current_interpolation)) {
  //             if (lexer->lookahead == '"') {
  //                 lexer->mark_end(lexer);
  //                 advance(lexer);
  //                 if (lexer->lookahead == '"') {
  //                     advance(lexer);
  //                     continue;
  //                 }
  //                 return did_advance;
  //             }
  //             if (lexer->lookahead == '{') {
  //                 ...open-brace probe...
  //                 if (lexer->lookahead == '{') {
  //                     advance(lexer);
  //                     brace_advanced = 0;
  //                     did_advance = true;
  //                     continue;
  //                 }
  //             }
  //         }
  a.label('content_verbatim');
  a.mov(R_TMP, R_TYPE).alui('and', R_TMP, VERBATIM);
  a.ifCmpI('eq', R_TMP, 0, 'content_regular');
  a.ifNChar(CH('"'), 'content_escapable_brace');
  a.markEnd().advance();
  a.ifNChar(CH('"'), 'content_done');
  a.advance().jmp('content');

  //         else if (is_regular(current_interpolation)) {
  //             if (lexer->lookahead == '\\' || lexer->lookahead == '\n' || lexer->lookahead == '"') {
  //                 lexer->mark_end(lexer);
  //                 return did_advance;
  //             }
  //             if (lexer->lookahead == '{') { ...same as verbatim... }
  //         }
  a.label('content_regular');
  a.mov(R_TMP, R_TYPE).alui('and', R_TMP, REGULAR);
  a.ifCmpI('eq', R_TMP, 0, 'content_tail');
  a.ifNClass(C_REGULAR_STOP, 'content_escapable_brace');
  a.markEnd().jmp('content_done');

  a.label('content_escapable_brace');
  a.ifNChar(CH('{'), 'content_tail');
  a.call('content_brace_probe');
  a.ifCmpI('ne', R_TMP, 0, 'content_done');
  a.ifNChar(CH('{'), 'content_tail');
  a.advance().const_(R_BRACES, 0).const_(R_ADVANCED, 1).jmp('content');

  //         if (lexer->lookahead != '{') {
  //             brace_advanced = 0;
  //         }
  //         advance(lexer);
  //         did_advance = true;
  //     }
  //     lexer->mark_end(lexer);
  //     return did_advance;
  // }
  // return false;
  a.label('content_tail');
  a.ifChar(CH('{'), 'content_advance');
  a.const_(R_BRACES, 0);
  a.label('content_advance').advance().const_(R_ADVANCED, 1).jmp('content');
  a.label('content_eof').markEnd();
  a.label('content_done').emitIf(R_ADVANCED, INTERPOLATION_STRING_CONTENT);

  a.label('fail').fail();

  // The open-brace probe all three string kinds share; R_TMP is 1 when the
  // content must end here:
  //
  //     lexer->mark_end(lexer);
  //     while (lexer->lookahead == '{' && brace_advanced < current_interpolation->open_brace_count) {
  //         advance(lexer);
  //         brace_advanced++;
  //     }
  //     if (brace_advanced == current_interpolation->open_brace_count &&
  //         (brace_advanced == 0 || lexer->lookahead != '{')) {
  //         return did_advance;
  //     }
  a.label('content_brace_probe').markEnd().const_(R_TMP, 0);
  a.label('content_brace_probe_loop');
  a.ifNChar(CH('{'), 'content_brace_probe_end');
  a.ifCmp('ge', R_BRACES, R_FRAME_BRACES, 'content_brace_probe_end');
  a.advance().alui('add', R_BRACES, 1).jmp('content_brace_probe_loop');
  a.label('content_brace_probe_end');
  a.ifCmp('ne', R_BRACES, R_FRAME_BRACES, 'content_brace_probe_ret');
  a.ifCmpI('eq', R_BRACES, 0, 'content_brace_probe_hit');
  a.ifChar(CH('{'), 'content_brace_probe_ret');
  a.label('content_brace_probe_hit').const_(R_TMP, 1);
  a.label('content_brace_probe_ret').ret();

  // while (iswspace(lexer->lookahead)) {
  //     skip(lexer);
  // }
  a.label('skip_space').ifNClass(C_SPACE, 'skip_space_ret');
  a.skip().jmp('skip_space');
  a.label('skip_space_ret').ret();

  // while (lexer->lookahead == '"') {
  //     advance(lexer);
  //     quote_count++;
  // }
  a.label('count_quotes').ifNChar(CH('"'), 'count_quotes_ret');
  a.advance();
  incByte(R_QUOTES);
  a.jmp('count_quotes');
  a.label('count_quotes_ret').ret();

  // static void skip_ws_and_comments(TSLexer *lexer) {
  //     for (;;) {
  //         int32_t c = lexer->lookahead;
  //         if (c == ' ' || c == '\t' || c == '\r' || c == '\n') {
  //             advance(lexer);
  //         } else if (c == '/') {
  //             advance(lexer);
  //             if (lexer->lookahead == '/') {
  //                 while (lexer->lookahead != 0 && lexer->lookahead != '\n') {
  //                     advance(lexer);
  //                 }
  //             } else if (lexer->lookahead == '*') {
  //                 advance(lexer);
  //                 int32_t prev = 0;
  //                 while (lexer->lookahead != 0 &&
  //                        !(prev == '*' && lexer->lookahead == '/')) {
  //                     prev = lexer->lookahead;
  //                     advance(lexer);
  //                 }
  //                 if (lexer->lookahead == '/') advance(lexer);
  //             } else {
  //                 return;
  //             }
  //         } else {
  //             return;
  //         }
  //     }
  // }
  a.label('skip_ws_and_comments');
  a.ifNClass(C_WS, 'swc_slash');
  a.advance().jmp('skip_ws_and_comments');
  a.label('swc_slash').ifNChar(CH('/'), 'swc_ret');
  a.advance();
  a.ifChar(CH('/'), 'swc_line');
  a.ifChar(CH('*'), 'swc_block');
  a.label('swc_ret').ret();
  a.label('swc_line').ifChar(0, 'skip_ws_and_comments');
  a.ifChar(CH('\n'), 'skip_ws_and_comments');
  a.advance().jmp('swc_line');
  a.label('swc_block').advance().const_(R_PREV, 0);
  a.label('swc_block_loop').ifChar(0, 'swc_block_end');
  a.ifCmpI('ne', R_PREV, CH('*'), 'swc_block_next');
  a.ifChar(CH('/'), 'swc_block_end');
  a.label('swc_block_next').lookahead(R_PREV).advance().jmp('swc_block_loop');
  a.label('swc_block_end').ifNChar(CH('/'), 'skip_ws_and_comments');
  a.advance().jmp('skip_ws_and_comments');

  // static LambdaScanResult scan_lambda_paren_open(TSLexer *lexer) {
  //     while (iswspace(lexer->lookahead)) {
  //         skip(lexer);
  //     }
  //     if (lexer->lookahead != '(') return LAMBDA_SCAN_NO_PAREN;
  //     advance(lexer);
  //     lexer->mark_end(lexer);
  //     bool saw_hard_modifier = false;
  //     bool expecting_element = true;
  //
  // NO_PAREN falls through to the preprocessor check; FAILED_AFTER_PAREN is
  // a plain `fail`.
  a.label('lambda_paren_open').call('skip_space');
  a.ifNChar(CH('('), 'preproc_check');
  a.advance().markEnd();
  a.const_(R_HARD_MODIFIER, 0).const_(R_EXPECT_ELEMENT, 1);

  //     for (;;) {
  //         skip_ws_and_comments(lexer);
  //         int32_t c = lexer->lookahead;
  //         if (c == 0) BAIL;   // EOF mid-list
  //         if (c == ')') {
  //             advance(lexer);
  //             skip_ws_and_comments(lexer);
  //             if (!saw_hard_modifier) BAIL;
  //             if (lexer->lookahead != '=') BAIL;
  //             advance(lexer);
  //             if (lexer->lookahead != '>') BAIL;
  //             lexer->result_symbol = LAMBDA_PAREN_OPEN;
  //             return LAMBDA_SCAN_SUCCESS;
  //         }
  //         if (!expecting_element) {
  //             if (c != ',') BAIL;
  //             advance(lexer);
  //             expecting_element = true;
  //             continue;
  //         }
  a.label('lambda_list').call('skip_ws_and_comments');
  a.ifChar(0, 'fail');
  a.ifNChar(CH(')'), 'lambda_not_close');
  a.advance().call('skip_ws_and_comments');
  a.ifCmpI('eq', R_HARD_MODIFIER, 0, 'fail');
  a.ifNChar(CH('='), 'fail');
  a.advance();
  a.ifNChar(CH('>'), 'fail');
  a.emit(LAMBDA_PAREN_OPEN);
  a.label('lambda_not_close');
  a.ifCmpI('ne', R_EXPECT_ELEMENT, 0, 'lambda_element');
  a.ifNChar(CH(','), 'fail');
  a.advance().const_(R_EXPECT_ELEMENT, 1).jmp('lambda_list');

  //         bool consumed_name = false;
  //         while (!consumed_name) {
  //             skip_ws_and_comments(lexer);
  //             if (!is_id_start(lexer->lookahead)) BAIL;
  //             char buf[9];  // "readonly" is 8 chars
  //             size_t n = consume_identifier_into(lexer, buf, sizeof(buf));
  //             bool is_hard_modifier = (n <= 8) && (
  //                 buf_equals(buf, n, "ref") ||
  //                 buf_equals(buf, n, "out") ||
  //                 buf_equals(buf, n, "in") ||
  //                 buf_equals(buf, n, "readonly")
  //             );
  //             bool is_soft_modifier = (n == 6) && buf_equals(buf, n, "scoped");
  //             if (is_hard_modifier) {
  //                 saw_hard_modifier = true;
  //             } else if (is_soft_modifier) {
  //             } else {
  //                 consumed_name = true;
  //             }
  //         }
  //         expecting_element = false;
  //     }
  //
  // The buffer keeps the low byte of the first nine characters, as `(char)`
  // does upstream; R_NAME_LENGTH stops counting at nine, which is all the
  // `n <= 8` test needs.
  a.label('lambda_element').call('skip_ws_and_comments');
  a.ifNClass(C_ID_START, 'fail');
  a.bufClr().const_(R_NAME_LENGTH, 0);
  a.label('lambda_ident').ifNClass(C_ID_CONTINUE, 'lambda_ident_end');
  a.ifCmpI('ge', R_NAME_LENGTH, 9, 'lambda_ident_advance');
  a.lookahead(R_CHAR).bufPush(R_CHAR).alui('add', R_NAME_LENGTH, 1);
  a.label('lambda_ident_advance').advance().jmp('lambda_ident');
  a.label('lambda_ident_end');
  a.ifCmpI('gt', R_NAME_LENGTH, 8, 'lambda_name');
  for (let i = 0; i < 4; i++) a.ifBufEq(i, 'lambda_hard');
  a.ifBufEq(4, 'lambda_element');
  a.label('lambda_name').const_(R_EXPECT_ELEMENT, 0).jmp('lambda_list');
  a.label('lambda_hard').const_(R_HARD_MODIFIER, 1).jmp('lambda_element');

  // static bool scan_preproc_else_if_start(TSLexer *lexer) {
  //     while (iswspace(lexer->lookahead)) {
  //         skip(lexer);
  //     }
  //     if (lexer->lookahead != '#') return false;
  //     advance(lexer);
  //     while (lexer->lookahead == ' ' || lexer->lookahead == '\t') advance(lexer);
  //     if (lexer->lookahead != 'i') return false;
  //     advance(lexer);
  //     if (lexer->lookahead != 'f') return false;
  //     advance(lexer);
  //     if (is_id_continue(lexer->lookahead)) return false;
  //     lexer->mark_end(lexer);
  //     while (lexer->lookahead != 0 && lexer->lookahead != '\n') advance(lexer);
  //     skip_ws_and_comments(lexer);
  //     const char *kw = "else";
  //     for (int i = 0; kw[i]; i++) {
  //         if (lexer->lookahead != (int32_t)kw[i]) return false;
  //         advance(lexer);
  //     }
  //     if (is_id_continue(lexer->lookahead)) return false;
  //     lexer->result_symbol = PREPROC_ELSE_IF_START;
  //     return true;
  // }
  a.label('preproc_else_if_start').call('skip_space');
  a.ifNChar(CH('#'), 'fail');
  a.advance();
  a.label('preproc_blank').ifChar(CH(' '), 'preproc_blank_advance');
  a.ifNChar(CH('\t'), 'preproc_if');
  a.label('preproc_blank_advance').advance().jmp('preproc_blank');
  a.label('preproc_if');
  for (const c of 'if') a.ifNChar(CH(c), 'fail').advance();
  a.ifClass(C_ID_CONTINUE, 'fail');
  a.markEnd();
  a.label('preproc_line').ifChar(0, 'preproc_else');
  a.ifChar(CH('\n'), 'preproc_else');
  a.advance().jmp('preproc_line');
  a.label('preproc_else').call('skip_ws_and_comments');
  for (const c of 'else') a.ifNChar(CH(c), 'fail').advance();
  a.ifClass(C_ID_CONTINUE, 'fail');
  a.emit(PREPROC_ELSE_IF_START);

  return {
    entry: 0,
    regPersist: 1 << R_RAW_QUOTES,
    stacks: [{ persist: true }],
    stackInit: [],
    classes: [
      ctype.space,
      union(ctype.alpha, one('_')),
      union(ctype.alnum, one('_')),
      union(one(' '), one('\t'), one('\r'), one('\n')),
      union(one('\\'), one('\n'), one('"')),
    ],
    maps: [],
    strings: MODIFIERS.map(bytes),
    validSets: [],
    jumpTable: [],
    code: a.build(),
  };
}

module.exports = { build };
