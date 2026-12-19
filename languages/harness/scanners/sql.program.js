// tree-sitter-sql's 188-line scanner (DerekStride's, as pinned in its
// manifest), hand-compiled to scanner-VM bytecode. The upstream C appears
// beside its instruction sequences.
//
// ## State
//
// Upstream keeps one heap string, the open dollar-quote tag, or NULL.
// Persistent stack 0 holds its bytes, opening `$` included, bottom first;
// empty is NULL. Serialize writes the string with its terminator and
// deserialize treats a length of 1 or less as NULL, so a tag can never be
// the empty string and the two correspond.
//
// ## Tags are bytes, cut at the first zero
//
// scan_dollar_string_tag stores each lookahead through `char c`, so a code
// point keeps only its low byte, and every comparison is a strcmp, so a tag
// ends at its first zero byte: `$aĀb$` (U+0100) is the tag `$a`, and the
// closing `$` is never part of it. The port stores and compares the low
// byte, and stops storing at the first zero byte while still consuming the
// rest of the tag.
//
// ## Limits
//
// Upstream serializes nothing for a tag of 1023 bytes or more, so the state
// is lost. The VM's stacks hold 256 entries, so a tag over 256 bytes traps
// (the scan fails) when it is stored. A candidate end tag is compared byte by
// byte as it is read, never stored, so a long word after a `$` in a string's
// body does not trap.
//
// ## Mutants
//
// Dropping each of the 70 source calls one at a time, 7 removals leave
// every trace unchanged, and every label is reached. Six clear a stack or
// zero a register that nothing has written yet in that scan: each site runs
// at most once per scan, the VM zeroes registers and the scratch stack at
// the start of one, and the persistent stack is cleared only on the path
// that has just found it empty. The seventh is the bound on the equal-tags
// loop, whose removal makes getidx trap past the end, and a trap fails the
// scan as the bound's own exit does.
'use strict';
const ctype = require('../ctype/wctype.utf8.json').classes;
const { Asm } = require('../../spike/scanner-vm/asm.js');

// enum TokenType
const DOLLAR_QUOTED_STRING_START_TAG = 0;
const DOLLAR_QUOTED_STRING_END_TAG = 1;
const DOLLAR_QUOTED_STRING = 2;

const S_TAG = 0;                          // state->start_tag
const S_NEW = 1;                          // the tag just read

const R_RET = 0;                          // helper result: a tag was read
const R_EQ = 1;                           // compare: equal so far
const R_I = 2;                            // compare: bytes matched
const R_N = 3;                            // length of the tag compared against
const R_C = 4;                            // the current byte
const R_END = 5;                          // a zero byte has ended the string
const R_T = 6;                            // scratch

const C_SPACE = 0;                        // iswspace

const CH = (c) => c.codePointAt(0);

function build() {
  const a = new Asm();
  const jz = (r, t) => a.ifCmpI('eq', r, 0, t);
  const jnz = (r, t) => a.ifCmpI('ne', r, 0, t);
  let n = 0;
  const L = (s) => `${s}_${n++}`;

  // while (iswspace(lexer->lookahead)) lexer->advance(lexer, true);
  const skipSpace = () => {
    const l = L('ws'), d = L('ws_d');
    a.label(l).ifNClass(C_SPACE, d).skip().jmp(l);
    a.label(d);
  };

  // R_C = (char)lexer->lookahead, as a byte.
  const byte = () => a.lookahead(R_C).alui('and', R_C, 0xff);

  // bool tree_sitter_sql_external_scanner_scan(...)
  a.label('entry');

  //   if (valid_symbols[DOLLAR_QUOTED_STRING_START_TAG] && state->start_tag == NULL) {
  //     while (iswspace(lexer->lookahead)) lexer->advance(lexer, true);
  //     char* start_tag = scan_dollar_string_tag(lexer);
  //     if (start_tag == NULL) return false;
  //     ... state->start_tag = start_tag;
  //     lexer->result_symbol = DOLLAR_QUOTED_STRING_START_TAG;
  //     return true;
  //   }
  a.ifNValid(DOLLAR_QUOTED_STRING_START_TAG, 'end');
  a.len(S_TAG, R_T);
  jnz(R_T, 'end');
  skipSpace();
  a.call('read_tag');
  jz(R_RET, 'F');
  a.clear(S_TAG).const_(R_I, 0).len(S_NEW, R_N);
  a.label('copy').ifCmp('ge', R_I, R_N, 'copy_d');
  a.getidx(S_NEW, R_T, R_I).push(S_TAG, R_T).alui('add', R_I, 1).jmp('copy');
  a.label('copy_d').emit(DOLLAR_QUOTED_STRING_START_TAG);

  //   if (valid_symbols[DOLLAR_QUOTED_STRING_END_TAG] && state->start_tag != NULL) {
  //     while (iswspace(lexer->lookahead)) lexer->advance(lexer, true);
  //     char* end_tag = scan_dollar_string_tag(lexer);
  //     if (end_tag != NULL && strcmp(end_tag, state->start_tag) == 0) {
  //       state->start_tag = NULL;
  //       lexer->result_symbol = DOLLAR_QUOTED_STRING_END_TAG;
  //       return true;
  //     }
  //     return false;
  //   }
  a.label('end').ifNValid(DOLLAR_QUOTED_STRING_END_TAG, 'dqs');
  a.len(S_TAG, R_T);
  jz(R_T, 'dqs');
  skipSpace();
  a.call('match_tag');
  jz(R_RET, 'F');
  jz(R_EQ, 'F');
  a.clear(S_TAG).emit(DOLLAR_QUOTED_STRING_END_TAG);

  //   if (valid_symbols[DOLLAR_QUOTED_STRING]) {
  //     lexer->mark_end(lexer);
  //     while (iswspace(lexer->lookahead)) lexer->advance(lexer, true);
  //     char* start_tag = scan_dollar_string_tag(lexer);
  //     if (start_tag == NULL) return false;
  //     if (state->start_tag != NULL && strcmp(state->start_tag, start_tag) == 0)
  //       return false;
  a.label('dqs').ifNValid(DOLLAR_QUOTED_STRING, 'F');
  a.markEnd();
  skipSpace();
  a.call('read_tag');
  jz(R_RET, 'F');
  a.len(S_TAG, R_T).len(S_NEW, R_N);
  jz(R_T, 'body');
  a.ifCmp('ne', R_T, R_N, 'body');
  a.const_(R_I, 0);
  a.label('same').ifCmp('ge', R_I, R_N, 'F');
  a.getidx(S_TAG, R_T, R_I).getidx(S_NEW, R_C, R_I);
  a.ifCmp('ne', R_T, R_C, 'body');
  a.alui('add', R_I, 1).jmp('same');

  //     while (true) {
  //       if (lexer->eof(lexer)) return false;
  //       end_tag = scan_dollar_string_tag(lexer);
  //       if (end_tag == NULL) { lexer->advance(lexer, false); continue; }
  //       if (strcmp(end_tag, start_tag) == 0) {
  //         lexer->mark_end(lexer);
  //         lexer->result_symbol = DOLLAR_QUOTED_STRING;
  //         return true;
  //       }
  //     }
  //   }
  //   return false;
  a.label('body').ifEof('F');
  a.call('match_new');
  jnz(R_RET, 'body_tag');
  a.advance().jmp('body');
  a.label('body_tag');
  jz(R_EQ, 'body');
  a.markEnd().emit(DOLLAR_QUOTED_STRING);

  a.label('F').fail();

  // static char* scan_dollar_string_tag(TSLexer *lexer)
  //   if (lexer->lookahead == '$') { add '$'; advance; } else return NULL;
  //   while (lexer->lookahead != '$' && !iswspace(lexer->lookahead) && !lexer->eof(lexer)) {
  //     add lookahead; advance;
  //   }
  //   if (lexer->lookahead == '$') { add '$'; advance; return tag; }
  //   return NULL;
  //
  // read_tag stores the tag on S_NEW. R_RET is 0 for NULL.
  a.label('read_tag').clear(S_NEW).const_(R_END, 0).const_(R_RET, 0);
  a.ifNChar(CH('$'), 'rt_r');
  a.const_(R_C, CH('$')).push(S_NEW, R_C).advance();
  a.label('rt_l').ifChar(CH('$'), 'rt_d').ifClass(C_SPACE, 'rt_d').ifEof('rt_d');
  byte();
  jnz(R_END, 'rt_adv');
  jnz(R_C, 'rt_push');
  a.const_(R_END, 1).jmp('rt_adv');
  a.label('rt_push').push(S_NEW, R_C);
  a.label('rt_adv').advance().jmp('rt_l');
  a.label('rt_d').ifNChar(CH('$'), 'rt_r');
  jnz(R_END, 'rt_last');
  a.const_(R_C, CH('$')).push(S_NEW, R_C);
  a.label('rt_last').advance().const_(R_RET, 1);
  a.label('rt_r').ret();

  // The same walk, comparing each stored byte against stack `k` instead of
  // storing it. R_RET is 0 for NULL; R_EQ is strcmp() == 0.
  const matcher = (name, k) => {
    const p = name;
    // One byte of the candidate: R_C.
    const step = () => {
      const skip = L(`${p}_s`);
      jnz(R_END, skip);
      const go = L(`${p}_g`);
      jnz(R_C, go);
      a.const_(R_END, 1).jmp(skip);
      a.label(go);
      const miss = L(`${p}_m`), next = L(`${p}_n`);
      a.ifCmp('ge', R_I, R_N, miss);
      a.getidx(k, R_T, R_I).ifCmp('ne', R_T, R_C, miss);
      a.jmp(next);
      a.label(miss).const_(R_EQ, 0);
      a.label(next).alui('add', R_I, 1);
      a.label(skip);
    };
    a.label(name).const_(R_END, 0).const_(R_RET, 0).const_(R_EQ, 1).const_(R_I, 0);
    a.len(k, R_N);
    a.ifNChar(CH('$'), `${p}_r`);
    a.const_(R_C, CH('$'));
    step();
    a.advance();
    a.label(`${p}_l`).ifChar(CH('$'), `${p}_d`).ifClass(C_SPACE, `${p}_d`).ifEof(`${p}_d`);
    byte();
    step();
    a.advance().jmp(`${p}_l`);
    a.label(`${p}_d`).ifNChar(CH('$'), `${p}_r`);
    a.const_(R_C, CH('$'));
    step();
    a.advance().const_(R_RET, 1);
    // strcmp also needs the lengths equal.
    a.ifCmp('eq', R_I, R_N, `${p}_r`);
    a.const_(R_EQ, 0);
    a.label(`${p}_r`).ret();
  };
  matcher('match_tag', S_TAG);
  matcher('match_new', S_NEW);

  return {
    entry: 0,
    regPersist: 0,
    stacks: [{ persist: true }, { persist: false }],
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
