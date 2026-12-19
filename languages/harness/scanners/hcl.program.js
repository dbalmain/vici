// tree-sitter-hcl 1.2.0's scanner, hand-compiled to scanner-VM bytecode. The
// upstream C appears beside its instruction sequences.
//
// State is a stack of contexts. Each is a ContextType and, for a heredoc, the
// identifier that closes it:
//
//   stack 0  one packed header per open context, oldest at the bottom:
//              bits 0-1   ContextType
//              bits 2-31  heredoc_identifier.len
//   stack 1  those identifiers' bytes as 7-bit codes, oldest context
//            first, packed four to an entry from the low bits up, so the
//            stack's last code is the end of the newest identifier
//
// The identifier is a `char` string filled by `STRING_PUSH(identifier,
// lexer->lookahead)`, so each code point is truncated to its low 8 bits and,
// `char` being signed on every host the oracle runs on, sign-extended. The
// close compares `lexer->lookahead == expected_identifier.data[i]`, an int32
// against that signed char, so a byte >= 0x80 can never match. A low byte
// of 0 (U+0100, U+4E00) matches a lookahead of 0, a NUL or the end of input.
// The port keeps bytes 0x00-0x7E as their own codes and every other byte as
// 0x7F, which reads back as -2 and so matches no lookahead. Not -1: the
// lexer reports an invalid UTF-8 byte as -1, and upstream's stored É (-55)
// does not match one (scanner_bounds_invalid_byte.hcl). Two states that
// differ only in which byte >= 0x80 an identifier holds behave identically
// and share one port state, so the replay's state bijection would flag a
// parse holding both; no fixture does. Two divergences remain, both from
// 129 values not fitting seven bits: a code point whose low byte is 0x7F
// (U+017F) matches a literal DEL on the closing line upstream and never
// here, and one whose low byte is 0xFF (ÿ, stored as -1) matches an invalid
// UTF-8 byte upstream and never here.
//
// Why 7-bit codes, four to an entry: the VM's stacks hold 256 entries and
// its serialized state 1024 bytes, each entry written as SLEB128. Four codes
// make a 28-bit value, stored sign-extended from bit 27, which SLEB writes
// in at most 4 bytes. A context costs upstream 8 bytes and the port at most
// 2 (its header), so every state upstream keeps fits both VM limits.
//
// Bounds. Upstream's serialize returns 0, which deserializes to an empty
// stack, when there are more than CHAR_MAX (127) contexts, an identifier is
// longer than 127 bytes, or the state would reach 1024 bytes: 4, plus 8 and
// the identifier per context. The port makes the same test before every
// accept (`accept`) and clears both stacks when it holds, setting R_GONE.
// Upstream serializes a discarded state as "" and an ordinary empty stack as
// a zero count; the port writes R_GONE so the two stay apart. Upstream's
// initial state is also "", the same as a discarded one, while the port's
// initial state is "" and its discarded one is not: one upstream state, two
// port states. scan() treats them alike (both stacks empty), but the parser
// compares serialized bytes, both to tell whether a token changed the
// scanner state (ts_lr.mjs's hasExternalScannerStateChange, which error
// recovery reads) and to decide whether two GLR versions may merge. So a
// first external token that discards the state reads as a change here and
// not upstream, and an initial and a discarded version will not merge here
// where upstream's would. The high-byte collapse runs the other way: two
// versions holding different high-byte heredoc identifiers (`<<É`, `<<Ü`)
// serialize alike and may merge here where upstream's may not. Both need an
// input past a bound or with a high-byte identifier, inside error recovery.
// The VM always writes its persistent registers, so it cannot serialize a
// discarded state as "", which is what closing the first gap would take.
// Any state
// upstream keeps holds under 1024 identifier bytes. While opening a heredoc
// the port stops storing bytes once the identifier passes 127 bytes or the
// stack is full; either way the accept that follows discards the state, as
// upstream's serialize would.
//
// The scanner_bounds_*.hcl fixtures pin each edge in the replay, but the
// replay cannot see a discard: upstream's next deserialize gets "", and the
// replay resets the port to match whatever the port serialized. A port with
// `accept_gone` removed replays clean. What does see it is a native-against-
// web parse of ident_128_body and nest_128: native errors, the web parser
// errors with the discard and parses clean without it (checked 2026-11-30
// with a scratch harness; no committed gate parses an erroring fixture on
// both sides).
//
// `skip_comment` is never called upstream, so it is not transcribed.
'use strict';
const fs = require('fs');
const path = require('path');
const { Asm } = require('../../spike/scanner-vm/asm.js');

const CTYPE = path.join(__dirname, '..', 'ctype', 'wctype.utf8.json');

// enum TokenType
const QUOTED_TEMPLATE_START = 0;
const QUOTED_TEMPLATE_END = 1;
const TEMPLATE_LITERAL_CHUNK = 2;
const TEMPLATE_INTERPOLATION_START = 3;
const TEMPLATE_INTERPOLATION_END = 4;
const TEMPLATE_DIRECTIVE_START = 5;
const TEMPLATE_DIRECTIVE_END = 6;
const HEREDOC_IDENTIFIER = 7;

// enum ContextType
const TEMPLATE_INTERPOLATION = 0;
const TEMPLATE_DIRECTIVE = 1;
const QUOTED_TEMPLATE = 2;
const HEREDOC_TEMPLATE = 3;

// Class table slots.
const C_SPACE = 0;                        // iswspace
const C_SPACE_NONL = 1;                   // iswspace && != '\n'
const C_IDENT = 2;                        // iswalnum || '_' || '-'
const C_XDIGIT = 3;                       // iswxdigit

// Stacks.
const S_CTX = 0;                          // persistent: packed headers
const S_CHARS = 1;                        // persistent: identifier bytes, flat

// Registers. R_GONE persists; the rest are transient.
const R_NL = 0;                           // has_leading_whitespace_with_newline
const R_TOP = 1;                          // top context's type, -1 when empty
const R_T = 2;                            // scratch
const R_LEN = 3;                          // identifier length
const R_I = 4;                            // loop index
const R_LA = 5;                           // lookahead
const R_C = 6;                            // an identifier byte
const R_SUM = 7;                          // identifier bytes in the stack
const R_P = 8;                            // a byte position in stack 1
const R_N = 9;                            // context count; scratch
const R_MAX = 10;                         // longest identifier
const R_SYM = 11;                         // the symbol `accept` emits
const R_GONE = 12;                        // the state was discarded

const CH = (c) => c.codePointAt(0);
const one = (c) => [CH(c), CH(c)];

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

function build() {
  const ctype = JSON.parse(fs.readFileSync(CTYPE, 'utf8')).classes;
  const a = new Asm();

  // in_context_type reads VEC_BACK; R_TOP caches its type for the whole scan,
  // refreshed after every push and pop. -1 matches no ContextType.
  a.label('entry').const_(R_GONE, 0);
  a.call('load_top');

  // bool has_leading_whitespace_with_newline = false;
  // while (iswspace(lexer->lookahead)) {
  //   if (lexer->lookahead == '\n') has_leading_whitespace_with_newline = true;
  //   skip(lexer);
  // }
  // if (lexer->lookahead == '\0') return false;
  a.label('ws').ifNClass(C_SPACE, 'ws_done');
  a.ifNChar(CH('\n'), 'ws_skip');
  a.const_(R_NL, 1);
  a.label('ws_skip').skip().jmp('ws');
  a.label('ws_done').ifChar(0, 'fail');

  // if (valid_symbols[QUOTED_TEMPLATE_START] && !in_quoted_context(scanner) &&
  //     lexer->lookahead == '"') {
  //   push QUOTED_TEMPLATE; return accept_and_advance(lexer, QUOTED_TEMPLATE_START);
  // }
  a.ifNValid(QUOTED_TEMPLATE_START, 'q_end');
  a.ifCmpI('eq', R_TOP, QUOTED_TEMPLATE, 'q_end');
  a.ifNChar(CH('"'), 'q_end');
  a.const_(R_T, QUOTED_TEMPLATE).push(S_CTX, R_T);
  a.advance().const_(R_SYM, QUOTED_TEMPLATE_START).jmp('accept');

  // if (valid_symbols[QUOTED_TEMPLATE_END] && in_quoted_context(scanner) &&
  //     lexer->lookahead == '"') {
  //   VEC_POP(scanner->context_stack);
  //   return accept_and_advance(lexer, QUOTED_TEMPLATE_END);
  // }
  a.label('q_end').ifNValid(QUOTED_TEMPLATE_END, 'i_start');
  a.ifCmpI('ne', R_TOP, QUOTED_TEMPLATE, 'i_start');
  a.ifNChar(CH('"'), 'i_start');
  a.call('pop_ctx');
  a.advance().const_(R_SYM, QUOTED_TEMPLATE_END).jmp('accept');

  // if (valid_symbols[TEMPLATE_INTERPOLATION_START] && valid_symbols[TEMPLATE_LITERAL_CHUNK] &&
  //     !in_interpolation_context(scanner) && lexer->lookahead == '$') {
  //   advance(lexer);
  //   if (lexer->lookahead == '{') {
  //     push TEMPLATE_INTERPOLATION;
  //     return accept_and_advance(lexer, TEMPLATE_INTERPOLATION_START);
  //   }
  //   if (lexer->lookahead == '$') {
  //     advance(lexer);
  //     if (lexer->lookahead == '{') return accept_and_advance(lexer, TEMPLATE_LITERAL_CHUNK);
  //   }
  //   return accept_inplace(lexer, TEMPLATE_LITERAL_CHUNK);
  // }
  a.label('i_start').ifNValid(TEMPLATE_INTERPOLATION_START, 'i_end');
  a.ifNValid(TEMPLATE_LITERAL_CHUNK, 'i_end');
  a.ifCmpI('eq', R_TOP, TEMPLATE_INTERPOLATION, 'i_end');
  a.ifNChar(CH('$'), 'i_end');
  a.advance().ifNChar(CH('{'), 'i_dollar');
  a.const_(R_T, TEMPLATE_INTERPOLATION).push(S_CTX, R_T);
  a.advance().const_(R_SYM, TEMPLATE_INTERPOLATION_START).jmp('accept');
  a.label('i_dollar').ifNChar(CH('$'), 'chunk_here');
  a.advance().ifNChar(CH('{'), 'chunk_here');
  a.jmp('chunk_advance');

  // if (valid_symbols[TEMPLATE_INTERPOLATION_END] && in_interpolation_context(scanner) &&
  //     lexer->lookahead == '}') {
  //   VEC_POP(scanner->context_stack);
  //   return accept_and_advance(lexer, TEMPLATE_INTERPOLATION_END);
  // }
  a.label('i_end').ifNValid(TEMPLATE_INTERPOLATION_END, 'd_start');
  a.ifCmpI('ne', R_TOP, TEMPLATE_INTERPOLATION, 'd_start');
  a.ifNChar(CH('}'), 'd_start');
  a.call('pop_ctx');
  a.advance().const_(R_SYM, TEMPLATE_INTERPOLATION_END).jmp('accept');

  // The directive arms are the interpolation arms with '%' for '$'.
  a.label('d_start').ifNValid(TEMPLATE_DIRECTIVE_START, 'd_end');
  a.ifNValid(TEMPLATE_LITERAL_CHUNK, 'd_end');
  a.ifCmpI('eq', R_TOP, TEMPLATE_DIRECTIVE, 'd_end');
  a.ifNChar(CH('%'), 'd_end');
  a.advance().ifNChar(CH('{'), 'd_percent');
  a.const_(R_T, TEMPLATE_DIRECTIVE).push(S_CTX, R_T);
  a.advance().const_(R_SYM, TEMPLATE_DIRECTIVE_START).jmp('accept');
  a.label('d_percent').ifNChar(CH('%'), 'chunk_here');
  a.advance().ifNChar(CH('{'), 'chunk_here');
  a.jmp('chunk_advance');

  a.label('d_end').ifNValid(TEMPLATE_DIRECTIVE_END, 'h_open');
  a.ifCmpI('ne', R_TOP, TEMPLATE_DIRECTIVE, 'h_open');
  a.ifNChar(CH('}'), 'h_open');
  a.call('pop_ctx');
  a.advance().const_(R_SYM, TEMPLATE_DIRECTIVE_END).jmp('accept');

  // if (valid_symbols[HEREDOC_IDENTIFIER] && !in_heredoc_context(scanner)) {
  //   String identifier = string_new();
  //   while (iswalnum(lexer->lookahead) || lexer->lookahead == '_' || lexer->lookahead == '-') {
  //     STRING_PUSH(identifier, lexer->lookahead);
  //     advance(lexer);
  //   }
  //   push HEREDOC_TEMPLATE with identifier;
  //   return accept_inplace(lexer, HEREDOC_IDENTIFIER);
  // }
  a.label('h_open').ifNValid(HEREDOC_IDENTIFIER, 'chunk_quoted');
  a.ifCmpI('eq', R_TOP, HEREDOC_TEMPLATE, 'h_close');
  a.const_(R_LEN, 0).call('sum_len');
  a.label('h_open_loop').ifNClass(C_IDENT, 'h_open_done');
  a.ifCmpI('ge', R_LEN, 128, 'h_open_count');
  a.ifCmpI('ge', R_SUM, 1024, 'h_open_count');
  a.lookahead(R_C).call('push_byte');
  a.label('h_open_count').alui('add', R_LEN, 1);
  a.advance().jmp('h_open_loop');
  a.label('h_open_done').mov(R_T, R_LEN).alui('shl', R_T, 2).alui('or', R_T, HEREDOC_TEMPLATE);
  a.push(S_CTX, R_T);
  a.const_(R_SYM, HEREDOC_IDENTIFIER).jmp('accept');

  // if (valid_symbols[HEREDOC_IDENTIFIER] && in_heredoc_context(scanner) &&
  //     has_leading_whitespace_with_newline) {
  //   String expected_identifier = VEC_BACK(scanner->context_stack).heredoc_identifier;
  //   for (size_t i = 0; i < expected_identifier.len; i++) {
  //     if (lexer->lookahead == expected_identifier.data[i]) advance(lexer);
  //     else return accept_inplace(lexer, TEMPLATE_LITERAL_CHUNK);
  //   }
  //   lexer->mark_end(lexer);
  //   while (iswspace(lexer->lookahead) && lexer->lookahead != '\n') advance(lexer);
  //   if (lexer->lookahead == '\n') {
  //     VEC_POP(scanner->context_stack);
  //     return accept_inplace(lexer, HEREDOC_IDENTIFIER);
  //   }
  //   advance(lexer);
  //   lexer->mark_end(lexer);
  //   return accept_inplace(lexer, TEMPLATE_LITERAL_CHUNK);
  // }
  a.label('h_close').ifCmpI('eq', R_NL, 0, 'chunk_quoted');
  a.call('sum_len').peek(S_CTX, R_LEN, 0).alui('sar', R_LEN, 2);
  a.mov(R_I, R_SUM).alu('sub', R_I, R_LEN);     // position of data[0]
  a.label('h_close_loop').ifCmp('ge', R_I, R_SUM, 'h_close_matched');
  a.mov(R_P, R_I).call('get_byte').lookahead(R_LA);
  a.ifCmp('ne', R_LA, R_C, 'chunk_here');
  a.advance().alui('add', R_I, 1).jmp('h_close_loop');
  a.label('h_close_matched').markEnd();
  a.label('h_close_ws').ifNClass(C_SPACE_NONL, 'h_close_ws_done');
  a.advance().jmp('h_close_ws');
  a.label('h_close_ws_done').ifNChar(CH('\n'), 'h_close_not');
  a.call('pop_ctx');
  a.const_(R_SYM, HEREDOC_IDENTIFIER).jmp('accept');
  a.label('h_close_not').advance().markEnd();
  a.const_(R_SYM, TEMPLATE_LITERAL_CHUNK).jmp('accept');

  // if (valid_symbols[TEMPLATE_LITERAL_CHUNK] && in_quoted_context(scanner)) {
  //   switch (lexer->lookahead) {
  //     case '\\':
  //       advance(lexer);
  //       switch (lexer->lookahead) {
  //         case '"': case 'n': case 'r': case 't': case '\\':
  //           return accept_and_advance(lexer, TEMPLATE_LITERAL_CHUNK);
  //         case 'u':
  //           for (int i = 0; i < 4; i++) if (!consume_wxdigit(lexer)) return false;
  //           return accept_and_advance(lexer, TEMPLATE_LITERAL_CHUNK);
  //         case 'U':
  //           for (int i = 0; i < 8; i++) if (!consume_wxdigit(lexer)) return false;
  //           return accept_and_advance(lexer, TEMPLATE_LITERAL_CHUNK);
  //         default:
  //           return false;
  //       }
  //   }
  // }
  a.label('chunk_quoted').ifNValid(TEMPLATE_LITERAL_CHUNK, 'fail');
  a.ifCmpI('ne', R_TOP, QUOTED_TEMPLATE, 'chunk_template');
  a.ifNChar(CH('\\'), 'chunk_template');
  a.advance();
  a.ifChar(CH('"'), 'chunk_advance');
  a.ifChar(CH('n'), 'chunk_advance');
  a.ifChar(CH('r'), 'chunk_advance');
  a.ifChar(CH('t'), 'chunk_advance');
  a.ifChar(CH('\\'), 'chunk_advance');
  a.const_(R_I, 4).ifChar(CH('u'), 'hex_loop');
  a.const_(R_I, 8).ifChar(CH('U'), 'hex_loop');
  a.jmp('fail');
  a.label('hex_loop').ifCmpI('eq', R_I, 0, 'chunk_advance');
  a.advance().ifNClass(C_XDIGIT, 'fail');
  a.alui('sub', R_I, 1).jmp('hex_loop');

  // if (valid_symbols[TEMPLATE_LITERAL_CHUNK] && in_template_context(scanner))
  //   return accept_and_advance(lexer, TEMPLATE_LITERAL_CHUNK);
  // return false;
  a.label('chunk_template').ifCmpI('eq', R_TOP, QUOTED_TEMPLATE, 'chunk_advance');
  a.ifCmpI('ne', R_TOP, HEREDOC_TEMPLATE, 'fail');
  a.label('chunk_advance').advance();
  a.label('chunk_here').const_(R_SYM, TEMPLATE_LITERAL_CHUNK).jmp('accept');

  a.label('fail').fail();

  // R_TOP = context_stack.len ? VEC_BACK(context_stack).type : -1
  a.label('load_top').const_(R_TOP, -1).len(S_CTX, R_T);
  a.ifCmpI('eq', R_T, 0, 'load_top_done');
  a.peek(S_CTX, R_TOP, 0).alui('and', R_TOP, 3);
  a.label('load_top_done').ret();

  // VEC_POP: drop the header and its identifier's bytes, then clear the
  // bytes above the new end in what is now the last entry.
  a.label('pop_ctx').call('sum_len').pop(S_CTX, R_LEN).alui('sar', R_LEN, 2);
  a.alu('sub', R_SUM, R_LEN);
  a.mov(R_N, R_SUM).alui('add', R_N, 3).alui('sar', R_N, 2);   // entries kept
  a.label('pop_ctx_loop').len(S_CHARS, R_T).ifCmp('le', R_T, R_N, 'pop_ctx_mask');
  a.pop(S_CHARS, R_C).jmp('pop_ctx_loop');
  a.label('pop_ctx_mask').mov(R_T, R_SUM).alui('and', R_T, 3).ifCmpI('eq', R_T, 0, 'pop_ctx_done');
  a.mov(R_P, R_T).alui('shl', R_P, 3).alu('sub', R_P, R_T).mov(R_T, R_P);     // 7 * kept
  a.const_(R_P, 1).alu('shl', R_P, R_T).alui('sub', R_P, 1);
  a.pop(S_CHARS, R_C).alu('and', R_C, R_P).push(S_CHARS, R_C);
  a.label('pop_ctx_done').ret();

  // R_SUM = identifier bytes held, R_N = contexts, R_MAX = longest identifier.
  a.label('sum_len').const_(R_SUM, 0).const_(R_MAX, 0).len(S_CTX, R_N).const_(R_I, 0);
  a.label('sum_len_loop').ifCmp('ge', R_I, R_N, 'sum_len_done');
  a.getidx(S_CTX, R_T, R_I).alui('sar', R_T, 2).alu('add', R_SUM, R_T);
  a.ifCmp('le', R_T, R_MAX, 'sum_len_next').mov(R_MAX, R_T);
  a.label('sum_len_next').alui('add', R_I, 1).jmp('sum_len_loop');
  a.label('sum_len_done').ret();

  // Append the code for R_C's low byte at position R_SUM, then R_SUM++.
  a.label('push_byte').alui('and', R_C, 0xff).ifCmpI('lt', R_C, 0x7f, 'push_byte_code');
  a.const_(R_C, 0x7f);
  a.label('push_byte_code').mov(R_T, R_SUM).alui('and', R_T, 3);
  a.ifCmpI('ne', R_T, 0, 'push_byte_or');
  a.push(S_CHARS, R_C).jmp('push_byte_done');
  a.label('push_byte_or').mov(R_N, R_T).alui('shl', R_N, 3).alu('sub', R_N, R_T);   // 7 * slot
  a.alu('shl', R_C, R_N);
  a.pop(S_CHARS, R_T).alu('or', R_T, R_C).alui('shl', R_T, 4).alui('sar', R_T, 4);
  a.push(S_CHARS, R_T);
  a.label('push_byte_done').alui('add', R_SUM, 1).ret();

  // R_C = the byte at position R_P as upstream compares it: the code, or -2.
  a.label('get_byte').mov(R_T, R_P).alui('sar', R_T, 2).getidx(S_CHARS, R_C, R_T);
  a.mov(R_T, R_P).alui('and', R_T, 3).mov(R_N, R_T).alui('shl', R_N, 3).alu('sub', R_N, R_T);
  a.alu('sar', R_C, R_N).alui('and', R_C, 0x7f);
  a.ifCmpI('ne', R_C, 0x7f, 'get_byte_done').const_(R_C, -2);
  a.label('get_byte_done').ret();

  // accept_inplace, after upstream's serialize bounds (see the header).
  a.label('accept').call('sum_len');
  a.ifCmpI('gt', R_N, 127, 'accept_gone').ifCmpI('gt', R_MAX, 127, 'accept_gone');
  a.mov(R_T, R_N).alui('shl', R_T, 3).alu('add', R_T, R_SUM).alui('add', R_T, 4);
  a.ifCmpI('lt', R_T, 1024, 'accept_emit');
  a.label('accept_gone').clear(S_CTX).clear(S_CHARS).const_(R_GONE, 1);
  a.label('accept_emit').emitR(R_SYM);

  return {
    entry: 0,
    regPersist: 1 << R_GONE,
    stacks: [{ persist: true }, { persist: true }],
    stackInit: [],
    classes: [
      ctype.space,
      punch(ctype.space, [CH('\n')]),
      union(ctype.alnum, one('_'), one('-')),
      ctype.xdigit,
    ],
    maps: [],
    strings: [],
    validSets: [],
    jumpTable: [],
    code: a.build(),
  };
}

module.exports = { build };
