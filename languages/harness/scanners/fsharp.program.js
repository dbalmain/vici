// tree-sitter-fsharp's scanner (0.3.13, common/scanner.h), hand-compiled to
// scanner-VM bytecode. Each block names the upstream helper or scan()
// section it transcribes, in upstream order, so the two can be read side by
// side.
//
// ## State
//
// Upstream holds four arrays and three byte scalars. The scalars are
// persistent registers 0..2. `indents` and `indent_kinds` are pushed and
// popped together everywhere, deserialize included, so they share persistent
// stack 0 as `column | kind_byte << 16`. `preprocessor_indents` and
// `preproc_kinds` move independently and get stacks 1 and 2.
//
// Upstream's deserialize always pushes a base level 0 (NORMAL) and serialize
// never writes it, so a scan that pops the base (an IN or a keyword DEDENT at
// the base level, which upstream does not guard) leaves state that restores
// as a lone base again. stackInit gives the base, and both exits push it back
// when the stack is empty, so the two states correspond.
//
// Upstream's peek_indent_length on an empty stack is undefined; `top` reads
// column 0 there.
//
// ## Registers
//
// Every found_* boolean of the whitespace walk has its own register, so the
// transcription can keep upstream's tests one for one. Four die before the
// final DEDENT section and are reused there (R_PIPE, R_SKP, R_FAIL, R_ARM);
// the comment at each reuse says so. Helpers use H1 and H2, never a caller's
// register, except where noted.
//
// Upstream's indents always hold at least the base: create and deserialize
// push it, and every pop_indent is followed by a return. So the `size > 0`
// guards always pass, here as upstream.
//
// ## Words
//
// Upstream reads words into char buffers of 9 or 10 bytes and only tests
// membership; the VM buffer holds the same prefix (8 or 9 characters) and the
// full length is counted separately, so the overflow tests are the same.
//
// ## Mutants
//
// Dropping each of the 926 source calls one at a time, 321 removals leave
// every trace unchanged. Every label is reached but three. `if_top` and
// `top_empty` are dead upstream too, by the base-level invariant above: the
// first is the else of an `indents.size > 0` test, and the second is `top`
// on an empty stack. `tai_push` (TYPE_APP_INDENT) is reachable in the parse
// table only at type-provider static arguments, and none of the 73 inputs,
// two of them written for it, makes it valid outside error recovery. The
// survivors by kind:
//
// - 59 drop a constant. 42 zero a transient the VM has already zeroed or a
//   later path overwrites. 17 set a value a later test reads only on paths
//   the inputs never take, one of them in the dead `if_top`.
// - 29 drop an advance, skip, mark_end or lookahead. Most sit inside a walk
//   to the end of a line or comment, where another branch consumes the same
//   characters. Four are mark_ends: one repeats a mark as upstream does, one
//   is in the dead `if_top`, and two, ending a stray `#else` or `#endif`, are
//   not explained.
// - 16 drop a stack or buffer op. Seven are emptiness tests on the indent
//   stack, which always passes; one is the dead `if_top`'s push; six clear
//   or test the word buffer; two read a stack and are not explained.
// - 217 drop a branch test or data move. These are not individually
//   explained. Many guard cases a later test also rejects; some will be gaps
//   in the fixtures. This is the least verified part of the port.
'use strict';
const { Asm } = require('../../spike/scanner-vm/asm.js');

const NEWLINE = 0;
const INDENT = 1;
const DEDENT = 2;
const THEN = 3;
const ELSE = 4;
const ELIF = 5;
const PREPROC_IF = 6;
const PREPROC_ELSE = 7;
const PREPROC_END = 8;
const CLASS = 9;
const BEGIN = 10;
const STRUCT = 11;
const INTERFACE = 12;
const END = 13;
const AND = 14;
const WITH = 15;
const TRIPLE_QUOTE_CONTENT = 16;
const FORMAT_TRIPLE_QUOTE_CONTENT = 17;
const BLOCK_COMMENT_CONTENT = 18;
const INSIDE_STRING = 19;
const NEWLINE_NO_ALIGNED = 20;
const TUPLE_MARKER = 21;
const QUOTED_CLOSE = 22;
const UNTYPED_QUOTED_CLOSE = 23;
const MULTI_DOLLAR_TRIPLE_QUOTE_START = 24;
const MULTI_DOLLAR_TRIPLE_QUOTED_CONTENT = 25;
const MULTI_DOLLAR_INTERP_START = 26;
const MULTI_DOLLAR_INTERP_END = 27;
const MULTI_DOLLAR_TRIPLE_QUOTE_END = 28;
const TYAPP_OPEN = 29;
const PAREN_INDENT = 30;
const TYPE_APP_INDENT = 31;
const TYPE_DECL_NEWLINE = 32;
const IN = 33;
const DO_KEYWORD = 34;
const TRY_INDENT = 35;
const PREPROC_INACTIVE = 36;
const ELEM_SEP = 37;
const BRACE_INDENT = 38;
const NEWLINE_INDENT = 39;
const ERROR_SENTINEL = 40;

// IndentKind, and the flags OR-ed into its byte.
const K_NORMAL = 0;
const K_PAREN = 1;
const K_TYPE_APP = 2;
const K_TRY = 3;
const K_BRACE = 4;
const MIDLINE = 0x80;
const STRANDED_LINE = 0x40;
const LAZY_BLOCK = 0x20;
const KIND_MASK = 0x1f;   // ~INDENT_KIND_FLAGS_MASK on a byte

const PP_STRUCTURED = 0;
const PP_STRAY = 1;

// COMMENTS_HAVE_*.
const CM_EMPTY = 1;
const CM_STAR_OP = 2;
const CM_QUOTE = 4;
const CM_NESTED = 8;

// LeadingWord.
const LW_OTHER = 0;
const LW_LAYOUT = 1;
const LW_OR = 2;
const LW_MEMBER = 3;

const S_IND = 0;   // indents | indent_kinds << 16
const S_PPI = 1;   // preprocessor_indents
const S_PPK = 2;   // preproc_kinds

// Persistent.
const R_LSTR = 0;  // line_stranded
const R_MD = 1;    // multi_dollar_count
const R_SD = 2;    // stranded_dedent
const PERSIST = 3;

const R_PSD = 3;     // prev_stranded_dedent
const R_EOL = 4;     // found_end_of_line
const R_SEMI = 5;    // found_end_of_line_semi_colon
const R_INFIX = 6;   // found_start_of_infix_op
const R_PIPE = 7;    // found_same_line_pipe_infix; the final section's kind
const R_BRK = 8;     // found_bracket_end
const R_PPEND = 9;   // found_preprocessor_end
const R_PPIF = 10;   // found_preproc_if
const R_PPELSE = 11; // found_preproc_else
const R_CMT = 12;    // found_comment_start
const R_ADV = 13;    // advanced_in_ws_walk
const R_SKP = 14;    // skipped_open_paren; later comment_only_line
const R_IL = 15;     // indent_length
const R_ARM = 16;    // elem_sep_armed; later looked_past_comments
const R_FAIL = 17;   // failed_block_opener || failed_at_sign_match; later
                     // input_ends_after_comments
const R_CUR = 18;    // top's column
const R_TOP = 19;    // top's whole entry
const R_T = 20;
const R_T2 = 21;
const R_T3 = 22;
const R_C = 23;
const R_X = 24;
const R_A = 25;      // argument; comments_fill's code_column
const R_B = 26;      // argument; comments_fill's code_start
const R_RET = 27;    // a helper's result; top's kind
const R_H1 = 28;
const R_H2 = 29;
const R_SYM = 30;
const R_H3 = 31;     // comments_fill's flags; is_type_application_open_ex's
                     // prev_was_caret

const CH = (c) => c.codePointAt(0);
const range = (a, b) => [CH(a), CH(b)];
const one = (c) => [CH(c), CH(c)];
const NONASCII = [128, 0x10ffff];

function union(...lists) {
  const pairs = [];
  for (const l of lists) for (let i = 0; i < l.length; i += 2) pairs.push([l[i], l[i + 1]]);
  pairs.sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [lo, hi] of pairs) {
    if (out.length && lo <= out[out.length - 1] + 1) {
      out[out.length - 1] = Math.max(out[out.length - 1], hi);
    } else {
      out.push(lo, hi);
    }
  }
  return out;
}
const ALPHA = union(range('a', 'z'), range('A', 'Z'));
const WORD = union(ALPHA, range('0', '9'), one('_'), one("'"));

const C_WORD = 0;     // is_word_char
const C_DIGIT = 1;
const C_LOWER = 2;
const C_LWSTART = 3;  // a letter or `_`: scan_leading_word's caller
const C_WORDX = 4;    // is_word_char or >= 0x80
const C_TYARG = 5;    // is_type_application_open_ex's plain characters
const C_WSF = 6;      // ' ' \t \n \r \f
const CLASSES = [
  WORD,
  range('0', '9'),
  range('a', 'z'),
  union(ALPHA, one('_')),
  union(WORD, NONASCII),
  union(WORD, ...' \t,*.:#^/|{}[]`%'.split('').map(one)),
  union(one(' '), one('\t'), one('\n'), one('\r'), one('\f')),
];

function build() {
  const a = new Asm();
  const strings = [];
  const S = (w) => {
    let i = strings.indexOf(w);
    if (i < 0) { i = strings.length; strings.push(w); }
    return i;
  };
  let gensym = 0;
  const L = (s) => `${s}_${gensym++}`;

  const emit = (sym) => a.const_(R_SYM, sym).jmp('T');
  const ifIn = (chars, t) => { for (const c of chars) a.ifChar(CH(c), t); };
  const bufIn = (words, t) => { for (const w of words) a.ifBufEq(S(w), t); };
  const jz = (r, t) => a.ifCmpI('eq', r, 0, t);
  const jnz = (r, t) => a.ifCmpI('ne', r, 0, t);
  const one_ = (r) => a.const_(r, 1);
  // Upstream's chained `if (lookahead == c) advance` ladders: falls through
  // with every character consumed, else jumps to fail.
  const advWord = (word, fail) => { for (const c of word) a.ifNChar(CH(c), fail).advance(); };
  // match_keyword_rest.
  const matchRest = (rest, fail) => { advWord(rest, fail); a.ifClass(C_WORD, fail); };
  // while (lookahead == ' ' || '\t') advance/skip
  const blanks = (move) => {
    const l = L('bl'), d = L('bl_d');
    a.label(l);
    a.ifChar(CH(' '), `${l}_m`).ifNChar(CH('\t'), d);
    a.label(`${l}_m`)[move]().jmp(l);
    a.label(d);
  };
  // is_paren_indent(kind): kind is PAREN or TYPE_APP -> t.
  const ifParenKind = (k, t) => a.ifCmpI('eq', k, K_PAREN, t).ifCmpI('eq', k, K_TYPE_APP, t);

  // ======================================================================
  // scan()
  a.label('entry');
  a.mov(R_PSD, R_SD).const_(R_SD, 0);

  a.ifNValid(ERROR_SENTINEL, 'inside_string');
  a.ifNEof('inside_string');
  a.len(S_IND, R_T).ifCmpI('gt', R_T, 1, 'emit_dedent');

  a.label('inside_string');
  a.ifNValid(INSIDE_STRING, 'structural').ifNValid(ERROR_SENTINEL, 'F');

  // ---- no structural token valid: only the stray-directive fallback -------
  a.label('structural');
  a.ifValid(ERROR_SENTINEL, 'tyapp');
  for (let i = 0; i < PREPROC_INACTIVE; i++) a.ifValid(i, 'tyapp');
  a.ifValid(BRACE_INDENT, 'tyapp').ifValid(NEWLINE_INDENT, 'tyapp');
  a.label('st_ws').ifNClass(C_WSF, 'st_hash');
  a.skip().jmp('st_ws');
  a.label('st_hash').ifNChar(CH('#'), 'F').advance();
  a.ifNChar(CH('i'), 'st_e').advance();
  a.ifNChar(CH('f'), 'F').advance().ifClass(C_WORD, 'F');
  a.const_(R_T, PP_STRAY).push(S_PPK, R_T);
  a.call('adv_eol').markEnd();
  emit(PREPROC_INACTIVE);
  a.label('st_e').ifNChar(CH('e'), 'F').advance();
  a.ifNChar(CH('l'), 'st_n').advance();
  advWord('se', 'F');
  a.ifClass(C_WORD, 'F').call('pp_stray');
  jz(R_RET, 'F');
  a.call('pop_ppk').call('swallow').markEnd();
  emit(PREPROC_INACTIVE);
  a.label('st_n').ifNChar(CH('n'), 'F').advance();
  advWord('dif', 'F');
  a.ifClass(C_WORD, 'F').call('pp_stray');
  jz(R_RET, 'F');
  a.call('pop_ppk').markEnd();
  emit(PREPROC_INACTIVE);

  // ---- TYAPP_OPEN ---------------------------------------------------------
  a.label('tyapp');
  a.ifNValid(TYAPP_OPEN, 'md').ifValid(ERROR_SENTINEL, 'md').ifNChar(CH('<'), 'md');
  a.markEnd().advance().markEnd().call('tyapp_ex');
  jz(R_RET, 'F');
  emit(TYAPP_OPEN);

  // ---- multi_dollar_count > 1: interpolation braces and the closing quotes --
  a.label('md');
  a.ifValid(ERROR_SENTINEL, 'tq').ifCmpI('le', R_MD, 1, 'tq');
  a.ifNValid(MULTI_DOLLAR_INTERP_START, 'md_end').ifNChar(CH('{'), 'md_end');
  a.const_(R_A, CH('{')).mov(R_B, R_MD).call('scan_n');
  jz(R_RET, 'md_end');
  emit(MULTI_DOLLAR_INTERP_START);
  a.label('md_end');
  a.ifNValid(MULTI_DOLLAR_INTERP_END, 'md_q').ifNChar(CH('}'), 'md_q');
  a.const_(R_A, CH('}')).mov(R_B, R_MD).call('scan_n');
  jz(R_RET, 'md_q');
  emit(MULTI_DOLLAR_INTERP_END);
  a.label('md_q');
  a.ifNValid(MULTI_DOLLAR_TRIPLE_QUOTE_END, 'tq').ifNChar(CH('"'), 'tq');
  a.const_(R_A, CH('"')).const_(R_B, 3).call('scan_n');
  jz(R_RET, 'tq');
  a.const_(R_MD, 0);
  emit(MULTI_DOLLAR_TRIPLE_QUOTE_END);

  // ---- triple-quoted string content --------------------------------------
  // R_X is_format, R_T2 is_multi_dollar, R_T3 has_content.
  a.label('tq');
  a.ifValid(ERROR_SENTINEL, 'tdn');
  a.ifValid(TRIPLE_QUOTE_CONTENT, 'tq_go');
  a.ifValid(FORMAT_TRIPLE_QUOTE_CONTENT, 'tq_go');
  a.ifNValid(MULTI_DOLLAR_TRIPLE_QUOTED_CONTENT, 'tdn');
  a.label('tq_go');
  a.ifNValid(FORMAT_TRIPLE_QUOTE_CONTENT, 'tq_f1');
  one_(R_X);
  a.label('tq_f1').ifNValid(MULTI_DOLLAR_TRIPLE_QUOTED_CONTENT, 'tq_f2');
  one_(R_T2);
  a.label('tq_f2').markEnd();
  a.label('tq_loop').ifChar(0, 'tq_done');
  a.ifNChar(CH('{'), 'tq_nb');
  a.mov(R_T, R_X).alu('or', R_T, R_T2);
  jz(R_T, 'tq_nb');
  a.markEnd();
  jnz(R_T2, 'tq_mdb');
  a.advance().ifNChar(CH('{'), 'tq_fb1');
  a.advance().markEnd();
  one_(R_T3);
  a.jmp('tq_loop');
  a.label('tq_fb1');
  jz(R_T3, 'F');
  a.jmp('tq_done');
  a.label('tq_mdb').const_(R_T, 0);
  a.label('tq_mdb_l').ifCmp('ge', R_T, R_MD, 'tq_mdb_yes');
  a.ifNChar(CH('{'), 'tq_mdb_no');
  a.advance().alui('add', R_T, 1).jmp('tq_mdb_l');
  a.label('tq_mdb_yes');
  jz(R_T3, 'F');
  a.jmp('tq_done');
  a.label('tq_mdb_no');
  one_(R_T3);
  a.markEnd().jmp('tq_loop');
  a.label('tq_nb').ifChar(CH('"'), 'tq_q');
  a.advance();
  one_(R_T3);
  a.jmp('tq_loop');
  a.label('tq_q');
  jz(R_T2, 'tq_q_plain');
  a.advance().ifNChar(CH('"'), 'tq_q_md');
  a.advance().ifChar(CH('"'), 'tq_done');
  a.label('tq_q_md');
  one_(R_T3);
  a.markEnd().jmp('tq_q_tail');
  a.label('tq_q_plain').markEnd().skip();
  a.ifNChar(CH('"'), 'tq_q_tail').skip();
  a.ifNChar(CH('"'), 'tq_q_tail').skip().jmp('tq_done');
  a.label('tq_q_tail');
  one_(R_T3);
  a.markEnd().jmp('tq_loop');
  a.label('tq_done');
  a.const_(R_SYM, MULTI_DOLLAR_TRIPLE_QUOTED_CONTENT);
  jnz(R_T2, 'T');
  a.const_(R_SYM, FORMAT_TRIPLE_QUOTE_CONTENT);
  jnz(R_X, 'T');
  emit(TRIPLE_QUOTE_CONTENT);

  // ---- TYPE_DECL_NEWLINE --------------------------------------------------
  // R_T next_indent.
  a.label('tdn');
  a.ifNValid(TYPE_DECL_NEWLINE, 'bcc').ifValid(ERROR_SENTINEL, 'bcc');
  a.ifEof('emit_tdn');
  a.ifChar(CH('\n'), 'tdn_nl').ifNChar(CH('\r'), 'bcc');
  a.label('tdn_nl').markEnd().const_(R_T, 0);
  a.label('tdn_ws');
  a.ifChar(CH('\n'), 'tdn_z').ifChar(CH('\r'), 'tdn_z');
  a.ifChar(CH(' '), 'tdn_sp').ifNChar(CH('\t'), 'tdn_out');
  a.alui('add', R_T, 8).skip().jmp('tdn_ws');
  a.label('tdn_sp').alui('add', R_T, 1).skip().jmp('tdn_ws');
  a.label('tdn_z').const_(R_T, 0).skip().jmp('tdn_ws');
  a.label('tdn_out').ifEof('emit_tdn');
  a.call('top').ifCmp('le', R_T, R_CUR, 'emit_tdn');
  a.label('tdn_attr').ifNChar(CH('['), 'tdn_w');
  a.skip().ifNChar(CH('<'), 'tdn_w');
  a.const_(R_T2, 0);
  a.label('tdn_attr_l').ifEof('tdn_attr_e');
  a.ifCmpI('ne', R_T2, CH('>'), 'tdn_attr_n').ifChar(CH(']'), 'tdn_attr_e');
  a.label('tdn_attr_n').lookahead(R_T2).skip().jmp('tdn_attr_l');
  a.label('tdn_attr_e').ifEof('tdn_attr_ws').skip();
  a.label('tdn_attr_ws');
  a.ifChar(CH(' '), 'tdn_attr_sk').ifChar(CH('\t'), 'tdn_attr_sk');
  a.ifChar(CH('\n'), 'tdn_attr_sk').ifNChar(CH('\r'), 'tdn_attr');
  a.label('tdn_attr_sk').skip().jmp('tdn_attr_ws');
  a.label('tdn_w').ifChar(CH('='), 'F').ifChar(CH('('), 'F');
  a.ifNClass(C_WORD, 'emit_tdn');
  a.bufClr().const_(R_T, 0);
  a.label('tdn_word').ifNClass(C_WORD, 'tdn_word_e');
  a.ifCmpI('ge', R_T, 9, 'tdn_word_n').lookahead(R_C).bufPush(R_C);
  a.label('tdn_word_n').alui('add', R_T, 1).skip().jmp('tdn_word');
  a.label('tdn_word_e').ifCmpI('ge', R_T, 10, 'emit_tdn');
  bufIn(['private', 'internal', 'public', 'with', 'when'], 'F');
  a.label('emit_tdn');
  emit(TYPE_DECL_NEWLINE);

  // ---- BLOCK_COMMENT_CONTENT ----------------------------------------------
  // R_T depth, R_T2 after_apostrophe, R_T3 in_char, R_C c, R_X escaped.
  a.label('bcc');
  a.ifNValid(BLOCK_COMMENT_CONTENT, 'ws_start').ifValid(ERROR_SENTINEL, 'ws_start');
  a.ifChar(CH(')'), 'F');
  a.markEnd().const_(R_T, 1);
  a.label('bcc_l').ifEof('bcc_done');
  a.lookahead(R_C).mov(R_T3, R_T2).const_(R_T2, 0);
  a.ifCmpI('ne', R_C, CH('*'), 'bcc_open');
  a.markEnd().advance().ifNChar(CH(')'), 'bcc_post');
  a.alui('sub', R_T, 1);
  jz(R_T, 'bcc_done');
  a.advance().markEnd().jmp('bcc_l');
  a.label('bcc_open').ifCmpI('ne', R_C, CH('('), 'bcc_str');
  a.advance().ifNChar(CH('*'), 'bcc_post');
  a.advance().ifNChar(CH(')'), 'bcc_nest');
  a.advance().jmp('bcc_l');
  a.label('bcc_nest').alui('add', R_T, 1).jmp('bcc_l');
  a.label('bcc_str').ifCmpI('ne', R_C, CH('"'), 'bcc_at');
  a.advance();
  jz(R_T3, 'bcc_str_s');
  a.ifNChar(CH("'"), 'bcc_str_s');
  a.advance().jmp('bcc_l');
  a.label('bcc_str_s').call('skip_str').jmp('bcc_l');
  a.label('bcc_at').ifCmpI('ne', R_C, CH('@'), 'bcc_esc');
  a.advance().ifNChar(CH('"'), 'bcc_post');
  a.advance().call('skip_verb').jmp('bcc_l');
  a.label('bcc_esc').ifCmpI('ne', R_C, CH('\\'), 'bcc_other');
  jz(R_T3, 'bcc_other');
  a.advance().lookahead(R_X);
  a.ifCmpI('ne', R_X, CH('"'), 'bcc_esc2');
  a.advance().ifNChar(CH("'"), 'bcc_str_s');
  a.advance().jmp('bcc_l');
  a.label('bcc_esc2');
  for (const c of "'\\afvntbr") a.ifCmpI('eq', R_X, CH(c), 'bcc_esc3');
  a.jmp('bcc_l');
  a.label('bcc_esc3').advance().ifNChar(CH("'"), 'bcc_esc4');
  a.advance().jmp('bcc_l');
  a.label('bcc_esc4').ifCmpI('ne', R_X, CH("'"), 'bcc_l');
  one_(R_T2);
  a.jmp('bcc_l');
  a.label('bcc_other').advance();
  for (const c of '\n\r\t\b') a.ifCmpI('eq', R_C, CH(c), 'bcc_l');
  a.label('bcc_post');
  jz(R_T3, 'bcc_ap');
  a.ifCmpI('gt', R_C, 0xffff, 'bcc_ap').ifNChar(CH("'"), 'bcc_ap');
  a.advance().jmp('bcc_l');
  a.label('bcc_ap').ifCmpI('ne', R_C, CH("'"), 'bcc_l');
  one_(R_T2);
  a.jmp('bcc_l');
  a.label('bcc_done').ifCmpI('le', R_T, 1, 'bcc_emit');
  a.markEnd();
  a.label('bcc_emit');
  emit(BLOCK_COMMENT_CONTENT);

  // ---- the whitespace walk --------------------------------------------------
  a.label('ws_start').markEnd().getColumn(R_IL);
  a.label('ws');
  a.ifChar(CH('\n'), 'ws_nl').ifChar(CH(' '), 'ws_sp');
  a.ifChar(CH('\r'), 'ws_cr').ifChar(CH('\f'), 'ws_cr');
  a.ifChar(CH('\t'), 'ws_tab').ifEof('ws_eof');
  a.ifChar(CH('/'), 'ws_sl').ifChar(CH('#'), 'ws_hash');
  a.jmp('ws_end');
  a.label('ws_nl');
  one_(R_EOL);
  a.const_(R_IL, 0).skip().jmp('ws');
  a.label('ws_sp').alui('add', R_IL, 1).skip().jmp('ws');
  a.label('ws_cr').const_(R_IL, 0).skip().jmp('ws');
  a.label('ws_tab').alui('add', R_IL, 8).skip().jmp('ws');
  a.label('ws_eof');
  one_(R_EOL);
  a.const_(R_IL, 0).jmp('ws_end');
  a.label('ws_sl').skip().ifValid(INSIDE_STRING, 'F').ifNChar(CH('/'), 'F');
  jnz(R_PPIF, 'ws_sl_c');
  jnz(R_PPEND, 'ws_sl_c');
  jz(R_PPELSE, 'F');
  a.label('ws_sl_c').call('skip_eol').jmp('ws');

  a.label('ws_hash');
  one_(R_ADV);
  a.advance().ifNChar(CH('e'), 'wh_i').advance();
  a.ifNChar(CH('n'), 'wh_el').advance();
  advWord('dif', 'ws');
  // #endif
  a.call('pp_stray');
  jz(R_RET, 'we_ns');
  a.ifValid(ERROR_SENTINEL, 'we_ns').ifClass(C_WORD, 'we_ns');
  a.call('pop_ppk').markEnd();
  emit(PREPROC_INACTIVE);
  a.label('we_ns');
  one_(R_PPEND);
  a.call('try_dedent_pp');
  jnz(R_RET, 'emit_dedent_popped');
  a.ifNValid(PREPROC_END, 'ws');
  a.len(S_PPI, R_T);
  jz(R_T, 'we_pop');
  a.pop(S_PPI, R_T);
  a.label('we_pop').call('pop_ppk').markEnd();
  emit(PREPROC_END);
  // #else
  a.label('wh_el').ifNChar(CH('l'), 'ws').advance();
  advWord('se', 'ws');
  a.call('pp_stray');
  jz(R_RET, 'wl_ns');
  a.ifValid(ERROR_SENTINEL, 'wl_ns').ifClass(C_WORD, 'wl_ns');
  a.call('pop_ppk').call('swallow').markEnd();
  emit(PREPROC_INACTIVE);
  a.label('wl_ns').call('try_dedent_pp');
  jnz(R_RET, 'emit_dedent_popped');
  a.ifNValid(PREPROC_ELSE, 'wl_later');
  a.markEnd();
  emit(PREPROC_ELSE);
  a.label('wl_later');
  one_(R_PPELSE);
  a.jmp('ws');
  // #indent, #if
  a.label('wh_i').ifNChar(CH('i'), 'wh_other').advance();
  a.ifNChar(CH('n'), 'wh_if');
  matchRest('ndent', 'F');
  a.ifValid(ERROR_SENTINEL, 'F');
  a.call('adv_eol').markEnd();
  emit(PREPROC_INACTIVE);
  a.label('wh_if').ifNChar(CH('f'), 'ws').advance();
  one_(R_PPIF);
  // A block open above the line and the branch's first content left of it.
  jz(R_EOL, 'if_b');
  a.ifNValid(DEDENT, 'if_b');
  a.len(S_IND, R_T).ifCmpI('le', R_T, 1, 'if_b');
  a.call('top').ifCmp('ge', R_IL, R_CUR, 'if_b');
  ifParenKind(R_RET, 'if_paren');
  a.jmp('if_peek');
  a.label('if_paren');
  jnz(R_IL, 'if_b');
  // R_T content_indent, R_T2 has_content.
  a.label('if_peek').call('adv_eol').const_(R_T, 0).const_(R_T2, 0);
  a.label('if_pk').ifEof('if_pk_done');
  a.ifChar(CH('\n'), 'if_pk_z').ifChar(CH('\r'), 'if_pk_z');
  a.ifChar(CH(' '), 'if_pk_sp').ifChar(CH('\t'), 'if_pk_tab');
  a.ifChar(CH('/'), 'if_pk_sl');
  one_(R_T2);
  a.jmp('if_pk_done');
  a.label('if_pk_z').const_(R_T, 0).advance().jmp('if_pk');
  a.label('if_pk_sp').alui('add', R_T, 1).advance().jmp('if_pk');
  a.label('if_pk_tab').alui('add', R_T, 8).advance().jmp('if_pk');
  a.label('if_pk_sl').advance().ifChar(CH('/'), 'if_pk_cm');
  one_(R_T2);
  a.jmp('if_pk_done');
  a.label('if_pk_cm').call('adv_eol').jmp('if_pk');
  a.label('if_pk_done');
  jz(R_T2, 'if_pk_ws');
  a.ifCmp('lt', R_T, R_CUR, 'emit_dedent');
  a.ifValid(ERROR_SENTINEL, 'if_pk_ws');
  ifIn('.)]},', 'if_pk_stray');
  a.jmp('if_pk_ws');
  a.label('if_pk_stray').const_(R_T, PP_STRAY).push(S_PPK, R_T).markEnd();
  emit(PREPROC_INACTIVE);
  a.label('if_pk_ws');
  one_(R_EOL);
  a.mov(R_IL, R_T).jmp('ws');
  a.label('if_b');
  a.ifValid(PREPROC_IF, 'if_c');
  a.ifValid(NEWLINE, 'if_skip').ifNValid(INDENT, 'if_c');
  a.label('if_skip').call('skip_eol').jmp('ws');
  a.label('if_c');
  a.ifValid(PREPROC_IF, 'if_e').ifValid(ERROR_SENTINEL, 'if_e');
  a.len(S_IND, R_T);
  jz(R_T, 'if_c2');
  a.ifValid(DEDENT, 'if_e');
  a.label('if_c2').ifClass(C_WORD, 'if_e');
  a.const_(R_T, PP_STRAY).push(S_PPK, R_T);
  a.call('adv_eol').markEnd();
  emit(PREPROC_INACTIVE);
  a.label('if_e').len(S_IND, R_T);
  jz(R_T, 'if_top');
  a.ifNValid(PREPROC_IF, 'emit_dedent');
  a.ifValid(ERROR_SENTINEL, 'if_adopt').ifClass(C_WORD, 'if_adopt');
  // R_T branch_start.
  a.call('adv_eol').markEnd().const_(R_T, 0);
  a.label('if_br').ifEof('if_br_done');
  a.ifChar(CH('\n'), 'if_br_adv').ifChar(CH('\r'), 'if_br_adv');
  a.ifChar(CH(' '), 'if_br_adv').ifChar(CH('\t'), 'if_br_adv');
  a.ifChar(CH('/'), 'if_br_sl');
  a.lookahead(R_T).jmp('if_br_done');
  a.label('if_br_adv').advance().jmp('if_br');
  a.label('if_br_sl').advance().ifChar(CH('/'), 'if_br_cm');
  a.const_(R_T, CH('/')).jmp('if_br_done');
  a.label('if_br_cm').call('adv_eol').jmp('if_br');
  a.label('if_br_done').call('pp_structured');
  jnz(R_RET, 'if_br_stray');
  for (const c of '.|)]},') a.ifCmpI('eq', R_T, CH(c), 'if_br_stray');
  a.jmp('F');
  a.label('if_br_stray').const_(R_T, PP_STRAY).push(S_PPK, R_T);
  emit(PREPROC_INACTIVE);
  a.label('if_adopt').call('top').push(S_PPI, R_CUR);
  a.const_(R_T, PP_STRUCTURED).push(S_PPK, R_T).jmp('ws');
  a.label('if_top').const_(R_T, PP_STRUCTURED).push(S_PPK, R_T).markEnd();
  emit(PREPROC_IF);
  // Any other directive.
  a.label('wh_other');
  jz(R_EOL, 'F');
  a.ifNValid(NEWLINE_NO_ALIGNED, 'wo_l');
  emit(NEWLINE_NO_ALIGNED);
  a.label('wo_l').ifNChar(CH('l'), 'wo_dig');
  a.advance().ifChar(CH('i'), 'F').jmp('wo_end');
  a.label('wo_dig').ifClass(C_DIGIT, 'F');
  a.label('wo_end');
  one_(R_PPEND);

  a.label('ws_end');
  jz(R_EOL, 'arm');
  a.const_(R_LSTR, 0);

  // ---- ELEM_SEP, phase 1: arm ------------------------------------------
  a.label('arm');
  a.ifNValid(ELEM_SEP, 'at').ifValid(ERROR_SENTINEL, 'at');
  jz(R_EOL, 'at');
  jnz(R_IL, 'at');
  a.ifEof('at');
  a.len(S_IND, R_T).ifCmpI('ne', R_T, 1, 'at');
  jnz(R_ADV, 'at');
  jnz(R_PPEND, 'at');
  jnz(R_PPIF, 'at');
  jnz(R_PPELSE, 'at');
  a.ifClass(C_WORD, 'arm_go').ifChar(CH('['), 'arm_go').ifNChar(CH('"'), 'at');
  a.label('arm_go');
  one_(R_ARM);
  a.markEnd();

  // ---- @> and @@> ---------------------------------------------------------
  a.label('at');
  a.ifValid(ERROR_SENTINEL, 'dollar').ifNChar(CH('@'), 'dollar');
  a.markEnd().advance().ifNChar(CH('@'), 'at1');
  a.advance().ifNChar(CH('>'), 'at_fail');
  a.ifNValid(DEDENT, 'at_uq');
  a.len(S_IND, R_T).ifCmpI('gt', R_T, 1, 'emit_dedent');
  a.label('at_uq').advance().markEnd();
  emit(UNTYPED_QUOTED_CLOSE);
  a.label('at1').ifNChar(CH('>'), 'at_fail');
  a.ifNValid(DEDENT, 'at_q');
  a.len(S_IND, R_T).ifCmpI('gt', R_T, 1, 'emit_dedent');
  a.label('at_q').advance().markEnd();
  emit(QUOTED_CLOSE);
  a.label('at_fail');
  one_(R_FAIL);
  one_(R_INFIX);

  // ---- a pending DEDENT/NEWLINE before a '$' --------------------------------
  // `dollarLayout(next)`: upstream's DEDENT-then-NEWLINE pair at a '$',
  // which falls to `next` when neither fires.
  const dollarLayout = (next) => {
    const nl = L('dl_nl'), dd = L('dl_dd');
    a.ifNValid(DEDENT, nl).ifCmp('ge', R_IL, R_CUR, nl);
    ifParenKind(R_RET, dd);
    a.jmp('emit_dedent');
    a.label(dd);
    a.ifCmpI('eq', R_IL, 0, 'emit_dedent').ifEof('emit_dedent');
    a.label(nl).ifNValid(NEWLINE, next).ifCmp('ne', R_IL, R_CUR, next);
    a.ifCmpI('eq', R_IL, 0, next);
    emit(NEWLINE);
  };
  a.label('dollar');
  a.ifValid(ERROR_SENTINEL, 'dollar2').ifNChar(CH('$'), 'dollar2');
  jz(R_EOL, 'dollar2');
  a.len(S_IND, R_T);
  jz(R_T, 'dollar2');
  a.call('top');
  dollarLayout('dollar2');
  // R_T dollar_count.
  a.label('dollar2');
  a.ifValid(ERROR_SENTINEL, 'blk').ifNChar(CH('$'), 'blk');
  a.ifNValid(MULTI_DOLLAR_TRIPLE_QUOTE_START, 'blk');
  a.markEnd().const_(R_T, 0);
  a.label('d2_l').ifNChar(CH('$'), 'd2_x').ifCmpI('ge', R_T, 255, 'd2_x');
  a.advance().alui('add', R_T, 1).jmp('d2_l');
  a.label('d2_x').ifCmpI('le', R_T, 1, 'd2_nm');
  a.const_(R_A, CH('"')).const_(R_B, 3).call('scan_n');
  jz(R_RET, 'd2_nm');
  a.mov(R_MD, R_T);
  emit(MULTI_DOLLAR_TRIPLE_QUOTE_START);
  a.label('d2_nm');
  jz(R_EOL, 'F');
  a.len(S_IND, R_T);
  jz(R_T, 'F');
  a.call('top');
  dollarLayout('F');

  // ---- block openers: class, begin, struct, interface -----------------------
  a.label('blk');
  for (const [first, rest, tok] of [
    ['c', 'lass', CLASS], ['b', 'egin', BEGIN],
    ['s', 'truct', STRUCT], ['i', 'nterface', INTERFACE],
  ]) {
    const next = L('blk_next');
    a.ifNValid(tok, next).ifNChar(CH(first), next);
    a.getColumn(R_IL).advance();
    matchRest(rest, 'blk_fail');
    if (tok === INTERFACE) {
      a.call('iface_block');
      jz(R_RET, 'blk_fail');
      emit(INTERFACE);
    } else {
      a.markEnd();
      emit(tok);
    }
    a.label(next);
  }
  a.jmp('nna');
  a.label('blk_fail');
  one_(R_FAIL);

  // ---- NEWLINE_NO_ALIGNED ---------------------------------------------------
  a.label('nna');
  jz(R_EOL, 'kw');
  a.ifNValid(NEWLINE_NO_ALIGNED, 'kw');
  jnz(R_INFIX, 'kw');
  a.ifNValid(DEDENT, 'nna_emit');
  a.len(S_IND, R_T).ifCmpI('le', R_T, 1, 'nna_emit');
  a.call('top').ifCmp('ge', R_IL, R_CUR, 'nna_emit');
  ifParenKind(R_RET, 'nna_paren');
  a.jmp('kw');
  a.label('nna_paren');
  jz(R_IL, 'kw');
  a.ifEof('kw');
  a.label('nna_emit');
  emit(NEWLINE_NO_ALIGNED);

  // ---- `;` -----------------------------------------------------------------
  // R_T saw_newline, R_T2 semi_terminator.
  a.label('kw');
  jnz(R_FAIL, 'semi_nl');
  a.ifNValid(NEWLINE, 'k_t').ifNChar(CH(';'), 'k_t');
  a.advance().ifNChar(CH(';'), 'sc_mark');
  a.advance();
  // R_T saw_newline, which earlier sections can leave nonzero.
  a.label('sc_mark').markEnd().const_(R_T, 0);
  a.label('sc_l');
  a.ifChar(CH('\n'), 'sc_nl').ifChar(CH('\r'), 'sc_adv').ifNChar(CH(' '), 'sc_sl');
  jz(R_T, 'sc_adv');
  a.alui('add', R_IL, 1).jmp('sc_adv');
  a.label('sc_nl');
  one_(R_T);
  a.const_(R_IL, 0);
  a.label('sc_adv').advance().jmp('sc_l');
  a.label('sc_sl').ifNChar(CH('/'), 'sc_out');
  a.advance().ifNChar(CH('/'), 'sc_out');
  a.call('adv_eol').jmp('sc_l');
  a.label('sc_out');
  jz(R_T, 'sc_term');
  one_(R_EOL);
  a.label('sc_term').const_(R_T2, 0);
  jnz(R_CMT, 'sc_term_d');
  a.len(S_IND, R_X).ifCmpI('ne', R_X, 1, 'sc_term_d');
  a.ifEof('sc_term_y');
  jz(R_T, 'sc_term_d');
  jnz(R_IL, 'sc_term_d');
  a.label('sc_term_y');
  one_(R_T2);
  a.label('sc_term_d');
  jz(R_T2, 'sc_sep');
  a.ifEof('sc_eof').ifNValid(ELEM_SEP, 'sc_eof').ifValid(ERROR_SENTINEL, 'sc_eof');
  a.ifClass(C_WORD, 'sc_arm').ifChar(CH('['), 'sc_arm').ifNChar(CH('"'), 'sc_eof');
  a.label('sc_arm').markEnd();
  one_(R_ARM);
  a.jmp('k_t');
  a.label('sc_eof').ifEof('F');
  a.label('sc_sep');
  one_(R_SEMI);

  // ---- the keyword chain -----------------------------------------------------
  // then
  a.label('k_t').ifNChar(CH('t'), 'k_a');
  a.ifValid(THEN, 'k_t1').ifNValid(DEDENT, 'k_a');
  a.label('k_t1').advance();
  advWord('hen', 'semi_nl');
  a.ifClass(C_WORD, 'semi_nl').ifNValid(THEN, 'emit_dedent');
  a.markEnd();
  emit(THEN);
  // and
  a.label('k_a').ifNChar(CH('a'), 'k_w');
  a.ifValid(AND, 'k_a1').ifNValid(DEDENT, 'k_w');
  a.label('k_a1').advance();
  advWord('nd', 'semi_nl');
  a.ifNChar(CH(' '), 'k_a_nw');
  a.ifNValid(AND, 'emit_dedent');
  jz(R_EOL, 'k_a_emit');
  a.ifNValid(DEDENT, 'k_a_emit');
  a.len(S_IND, R_T);
  jz(R_T, 'k_a_emit');
  a.call('top').ifCmp('ge', R_IL, R_CUR, 'k_a_emit');
  // Spaces only here, unlike the other blank runs. R_T word_len.
  a.label('k_a_sp').ifNChar(CH(' '), 'k_a_sp_d').advance().jmp('k_a_sp');
  a.label('k_a_sp_d').bufClr().const_(R_T, 0);
  a.label('k_a_word').ifNClass(C_WORD, 'k_a_word_e').ifCmpI('ge', R_T, 8, 'k_a_word_e');
  a.lookahead(R_C).bufPush(R_C).alui('add', R_T, 1).advance().jmp('k_a_word');
  a.label('k_a_word_e');
  jnz(R_T, 'k_a_acc');
  a.ifChar(CH('['), 'F');
  a.label('k_a_acc').ifClass(C_WORD, 'emit_dedent');
  bufIn(['get', 'set', 'inline', 'private', 'internal', 'public'], 'F');
  a.jmp('emit_dedent');
  a.label('k_a_emit').markEnd();
  emit(AND);
  a.label('k_a_nw').ifClass(C_WORD, 'semi_nl');
  a.ifNValid(AND, 'k_a_dd').markEnd();
  emit(AND);
  a.label('k_a_dd').ifValid(DEDENT, 'emit_dedent').jmp('semi_nl');
  // with
  a.label('k_w').ifNChar(CH('w'), 'k_d');
  a.ifValid(WITH, 'k_w1').ifNValid(DEDENT, 'k_d');
  a.label('k_w1').advance();
  advWord('ith', 'semi_nl');
  // The else-if after a word character tests !is_word_char again: dead.
  a.ifClass(C_WORD, 'semi_nl');
  a.ifNValid(DEDENT, 'k_w_nl').ifValid(WITH, 'k_w_nl');
  a.call('top').ifCmpI('eq', R_RET, K_TRY, 'emit_dedent');
  a.label('k_w_nl').ifNValid(NEWLINE, 'k_w_w');
  jz(R_EOL, 'k_w_w');
  a.ifValid(WITH, 'k_w_w');
  a.len(S_IND, R_T);
  jz(R_T, 'k_w_w');
  a.call('top').ifCmp('ne', R_IL, R_CUR, 'k_w_w');
  emit(NEWLINE);
  a.label('k_w_w').ifNValid(WITH, 'emit_dedent').markEnd();
  emit(WITH);
  // do
  a.label('k_d').ifNChar(CH('d'), 'k_i').ifNValid(DO_KEYWORD, 'k_i');
  a.advance().ifNChar(CH('o'), 'semi_nl');
  a.advance().ifClass(C_WORD, 'semi_nl').ifChar(CH('!'), 'semi_nl');
  a.markEnd();
  emit(DO_KEYWORD);
  // in
  a.label('k_i').ifNChar(CH('i'), 'k_e');
  a.ifValid(IN, 'k_i1').ifNValid(DEDENT, 'k_e');
  a.label('k_i1').advance().ifNChar(CH('n'), 'semi_nl');
  a.advance().ifClass(C_WORD, 'semi_nl');
  a.ifNValid(IN, 'k_i_dd');
  a.call('pop_indent').markEnd();
  emit(IN);
  // R_T index, R_T2 size.
  a.label('k_i_dd').const_(R_T, 0).len(S_IND, R_T2);
  a.label('k_i_l').ifCmp('ge', R_T, R_T2, 'k_i_nb');
  a.getidx(S_IND, R_X, R_T).alui('sar', R_X, 16).alui('and', R_X, 0xff);
  a.ifCmpI('eq', R_X, K_BRACE, 'semi_nl');
  a.alui('add', R_T, 1).jmp('k_i_l');
  a.label('k_i_nb').ifCmpI('gt', R_T2, 1, 'emit_dedent').jmp('semi_nl');
  // else, elif, end. R_T3 token_indent_level.
  a.label('k_e').ifNChar(CH('e'), 'k_br');
  a.ifValid(ELSE, 'k_e1').ifValid(ELIF, 'k_e1').ifValid(END, 'k_e1');
  a.ifNValid(DEDENT, 'k_br');
  a.label('k_e1').advance().getColumn(R_T3);
  a.ifNChar(CH('l'), 'k_en').advance();
  a.ifNChar(CH('s'), 'k_el_i');
  a.ifValid(ELSE, 'k_es').ifNValid(DEDENT, 'k_el_i');
  a.label('k_es').advance().ifNChar(CH('e'), 'semi_nl');
  a.advance().ifClass(C_WORD, 'semi_nl');
  a.ifNValid(ELSE, 'emit_dedent');
  a.len(S_IND, R_T);
  jz(R_T, 'k_es_emit');
  a.call('top');
  ifParenKind(R_RET, 'k_es_emit');
  a.ifCmp('lt', R_T3, R_CUR, 'emit_dedent');
  a.label('k_es_emit').markEnd();
  blanks('advance');
  a.ifNChar(CH('i'), 'k_es_else').advance();
  a.ifNChar(CH('f'), 'k_es_else').advance();
  a.ifClass(C_WORD, 'k_es_else').markEnd();
  emit(ELIF);
  a.label('k_es_else');
  emit(ELSE);
  a.label('k_el_i').ifNChar(CH('i'), 'semi_nl');
  a.ifValid(ELIF, 'k_ei').ifNValid(DEDENT, 'semi_nl');
  a.label('k_ei').advance().ifNChar(CH('f'), 'semi_nl');
  a.advance().ifClass(C_WORD, 'semi_nl');
  a.ifNValid(ELIF, 'emit_dedent');
  a.len(S_IND, R_T);
  jz(R_T, 'k_ei_emit');
  a.call('top');
  ifParenKind(R_RET, 'k_ei_emit');
  a.ifCmp('lt', R_T3, R_CUR, 'emit_dedent');
  a.label('k_ei_emit').markEnd();
  emit(ELIF);
  a.label('k_en').ifNChar(CH('n'), 'semi_nl');
  a.ifValid(END, 'k_en1').ifNValid(DEDENT, 'semi_nl');
  a.label('k_en1').advance().ifNChar(CH('d'), 'semi_nl');
  a.advance().ifClass(C_WORD, 'semi_nl');
  a.ifNValid(END, 'k_en_dd').markEnd();
  emit(END);
  a.label('k_en_dd').ifNValid(DEDENT, 'semi_nl');
  a.len(S_IND, R_T).ifCmpI('gt', R_T, 0, 'emit_dedent').jmp('semi_nl');
  // a closing bracket, an infix operator, '|', '('
  a.label('k_br');
  ifIn(')]}', 'k_br_y');
  a.call('is_infix');
  jz(R_RET, 'k_pipe');
  one_(R_INFIX);
  a.jmp('semi_nl');
  a.label('k_br_y');
  one_(R_BRK);
  a.jmp('semi_nl');
  a.label('k_pipe').ifNChar(CH('|'), 'k_paren');
  a.skip().lookahead(R_C);
  a.ifCmpI('eq', R_C, CH(']'), 'k_br_y').ifCmpI('eq', R_C, CH('}'), 'k_br_y');
  a.ifCmpI('eq', R_C, CH('>'), 'k_pipe_inf');
  for (const c of ' "([`') a.ifCmpI('eq', R_C, CH(c), 'k_pat');
  a.ifClassR(C_WORD, R_C, 'k_pat');
  a.label('k_pipe_inf');
  one_(R_INFIX);
  a.jmp('semi_nl');
  a.label('k_pat');
  jnz(R_EOL, 'k_pat_nl');
  one_(R_INFIX);
  one_(R_PIPE);
  a.jmp('semi_nl');
  a.label('k_pat_nl');
  jnz(R_IL, 'k_pat_1');
  one_(R_IL);
  a.label('k_pat_1').len(S_IND, R_T);
  jz(R_T, 'semi_nl');
  a.call('top').ifCmp('ne', R_IL, R_CUR, 'semi_nl');
  jz(R_IL, 'semi_nl');
  jnz(R_INFIX, 'semi_nl');
  jnz(R_BRK, 'semi_nl');
  a.ifNValid(NEWLINE, 'semi_nl');
  jnz(R_PPEND, 'semi_nl');
  emit(NEWLINE);
  a.label('k_paren').ifNChar(CH('('), 'semi_nl');
  a.skip();
  one_(R_SKP);
  a.ifNChar(CH('*'), 'semi_nl').skip().ifChar(CH(')'), 'semi_nl');
  one_(R_CMT);

  // ---- NEWLINE after a line-ending ';' ---------------------------------------
  // R_T needs_dedent.
  a.label('semi_nl');
  a.ifNValid(NEWLINE, 'nli');
  jz(R_SEMI, 'nli');
  jnz(R_CMT, 'nli');
  jnz(R_BRK, 'nli');
  a.const_(R_T, 0);
  jz(R_EOL, 'sn_dec');
  a.ifNValid(DEDENT, 'sn_dec');
  a.len(S_IND, R_T2);
  jz(R_T2, 'sn_dec');
  a.call('top').ifCmp('ge', R_IL, R_CUR, 'sn_dec');
  ifParenKind(R_RET, 'sn_paren');
  a.jmp('sn_y');
  a.label('sn_paren');
  jz(R_IL, 'sn_y');
  a.ifNEof('sn_dec');
  a.label('sn_y');
  one_(R_T);
  jz(R_IL, 'sn_dec');
  // has_matching_level over lvl + 1 < size. R_T2 is still the size.
  a.const_(R_T3, 0).alui('sub', R_T2, 1);
  a.label('sn_l').ifCmp('ge', R_T3, R_T2, 'sn_none');
  a.getidx(S_IND, R_X, R_T3).alui('and', R_X, 0xffff);
  a.ifCmp('eq', R_X, R_IL, 'sn_dec');
  a.alui('add', R_T3, 1).jmp('sn_l');
  a.label('sn_none').const_(R_T, 0);
  a.label('sn_dec');
  jnz(R_T, 'nli');
  emit(NEWLINE);

  // ---- NEWLINE_INDENT --------------------------------------------------------
  // R_T block_column_from_code, R_T2 block_column.
  a.label('nli');
  a.ifNValid(NEWLINE_INDENT, 'try').ifValid(ERROR_SENTINEL, 'try');
  jz(R_EOL, 'try');
  a.ifEof('try');
  jnz(R_BRK, 'try');
  jnz(R_PPEND, 'try');
  a.mov(R_T2, R_IL).const_(R_T, 1);
  jz(R_CMT, 'nli_chk');
  a.const_(R_T, 0).const_(R_H3, 0).call('cfill');
  jnz(R_RET, 'F');
  jnz(R_H3, 'nli_chk');
  a.mov(R_T2, R_A).const_(R_T, 1);
  a.label('nli_chk').len(S_IND, R_X);
  jz(R_X, 'nli_push');
  a.call('top').ifCmp('ge', R_T2, R_CUR, 'nli_push');
  jz(R_T, 'nli_cm');
  jz(R_T2, 'nli_cm');
  ifParenKind(R_RET, 'nli_push');
  a.ifCmpI('eq', R_RET, K_BRACE, 'nli_push');
  a.label('nli_cm');
  jnz(R_CMT, 'F');
  a.jmp('try');
  a.label('nli_push').mov(R_A, R_T2).const_(R_B, K_NORMAL | LAZY_BLOCK).call('push_indent');
  emit(NEWLINE_INDENT);

  // ---- TRY_INDENT, INDENT, PAREN_INDENT, BRACE_INDENT, TYPE_APP_INDENT ------
  const indentGate = (tok, next) => {
    a.ifNValid(tok, next).ifValid(ERROR_SENTINEL, next);
    jnz(R_BRK, next);
    jnz(R_PPEND, next);
    jnz(R_PIPE, next);
  };
  a.label('try');
  indentGate(TRY_INDENT, 'ind');
  a.mov(R_A, R_IL).const_(R_B, K_TRY).call('push_indent');
  emit(TRY_INDENT);
  a.label('ind');
  indentGate(INDENT, 'pind');
  jz(R_CMT, 'ind_ok');
  jz(R_EOL, 'pind');
  a.label('ind_ok').const_(R_B, K_NORMAL);
  jnz(R_EOL, 'ind_push');
  a.const_(R_B, MIDLINE);
  jz(R_LSTR, 'ind_push');
  a.const_(R_B, MIDLINE | STRANDED_LINE);
  a.label('ind_push').mov(R_A, R_IL).call('push_indent');
  emit(INDENT);
  a.label('pind');
  indentGate(PAREN_INDENT, 'bind');
  jnz(R_SKP, 'pind_push');
  a.ifChar(CH('^'), 'pind_srtp').ifNChar(CH("'"), 'pind_push');
  a.label('pind_srtp');
  jnz(R_EOL, 'pind_push');
  jnz(R_ADV, 'pind_push');
  a.call('srtp');
  jnz(R_RET, 'F');
  a.label('pind_push').mov(R_A, R_IL).const_(R_B, K_PAREN).call('push_indent');
  emit(PAREN_INDENT);
  a.label('bind');
  indentGate(BRACE_INDENT, 'tai');
  a.mov(R_A, R_IL).const_(R_B, K_BRACE).call('push_indent');
  emit(BRACE_INDENT);
  a.label('tai');
  indentGate(TYPE_APP_INDENT, 'fin');
  jnz(R_EOL, 'tai_push');
  a.call('tyapp_ex');
  jz(R_RET, 'fin');
  jz(R_B, 'fin');
  a.label('tai_push').mov(R_A, R_IL).const_(R_B, K_TYPE_APP).call('push_indent');
  emit(TYPE_APP_INDENT);

  // ---- the final layout decisions ------------------------------------------
  // R_PIPE is dead from here and holds the top's kind.
  a.label('fin').len(S_IND, R_T);
  jz(R_T, 'F');
  a.call('top').mov(R_PIPE, R_RET);
  jnz(R_BRK, 'fin_tac');
  a.ifCmpI('ne', R_PIPE, K_TYPE_APP, 'fin_eol').ifNChar(CH('>'), 'fin_eol');
  a.ifNValid(DEDENT, 'fin_eol');
  a.label('fin_tac').ifValid(DEDENT, 'emit_dedent');
  a.label('fin_eol');
  jz(R_EOL, 'F');
  // NEWLINE at the scope's column, or a brace block's separator.
  a.ifCmp('eq', R_IL, R_CUR, 'fin_nl');
  a.ifCmpI('ne', R_PIPE, K_BRACE, 'fin_str').ifCmp('ge', R_IL, R_CUR, 'fin_str');
  a.label('fin_nl');
  jz(R_IL, 'fin_str');
  jnz(R_INFIX, 'fin_str');
  jnz(R_BRK, 'fin_str');
  a.ifNValid(NEWLINE, 'fin_str');
  jnz(R_PPEND, 'fin_str');
  jnz(R_CMT, 'fin_str');
  emit(NEWLINE);
  // A pending stranded dedent.
  a.label('fin_str');
  jz(R_PSD, 'fin_sep');
  a.ifCmp('le', R_IL, R_CUR, 'fin_sep').ifNValid(NEWLINE, 'fin_sep');
  jnz(R_INFIX, 'fin_sep');
  jnz(R_BRK, 'fin_sep');
  jnz(R_PPEND, 'fin_sep');
  jnz(R_CMT, 'fin_sep');
  one_(R_LSTR);
  emit(NEWLINE);
  a.label('fin_sep');
  jz(R_ARM, 'fin_cm');
  emit(ELEM_SEP);

  // A line led by block comments, left of the current scope. R_SKP is
  // comment_only_line, R_FAIL input_ends_after_comments and R_ARM
  // looked_past_comments from here. R_ARM is 0 on arrival (an armed scan
  // has emitted); the other two may still hold their first owners' values.
  // R_T keep_comment_column, R_T2 continues, R_T3 member_keyword.
  a.label('fin_cm').const_(R_SKP, 0).const_(R_FAIL, 0);
  jz(R_CMT, 'cd');
  jnz(R_PPEND, 'cd');
  jnz(R_PPIF, 'cd');
  jnz(R_PPELSE, 'cd');
  a.ifCmp('ge', R_IL, R_CUR, 'cd');
  one_(R_ARM);
  a.const_(R_H3, 0).call('cfill').mov(R_SKP, R_RET);
  a.ifNEof('fin_cm_1');
  one_(R_FAIL);
  a.label('fin_cm_1');
  jnz(R_SKP, 'cd');
  a.mov(R_X, R_TOP).alui('sar', R_X, 16).alui('and', R_X, LAZY_BLOCK);
  jz(R_X, 'fin_cm_2');
  a.ifCmp('gt', R_A, R_CUR, 'F');
  a.label('fin_cm_2').mov(R_T, R_H3).alui('and', R_T, CM_STAR_OP | CM_QUOTE | CM_NESTED);
  a.const_(R_T2, 0).const_(R_T3, 0);
  jnz(R_T, 'fin_cm_after');
  a.ifCmpI('ne', R_B, CH('/'), 'fin_cm_3');
  one_(R_T2);
  a.jmp('fin_cm_after');
  a.label('fin_cm_3').ifCmpI('eq', R_B, CH('('), 'fin_cm_after');
  ifIn(')]};', 'fin_cm_keep');
  a.ifNClass(C_LWSTART, 'fin_cm_pipe');
  a.call('leading_word');
  a.ifCmpI('eq', R_RET, LW_LAYOUT, 'fin_cm_keep');
  a.ifCmpI('eq', R_RET, LW_OR, 'fin_cm_cont');
  a.ifCmpI('ne', R_RET, LW_MEMBER, 'fin_cm_after');
  one_(R_T3);
  a.jmp('fin_cm_after');
  a.label('fin_cm_pipe').ifNChar(CH('|'), 'fin_cm_inf');
  a.skip().lookahead(R_C);
  a.ifCmpI('eq', R_C, CH(']'), 'fin_cm_keep').ifCmpI('eq', R_C, CH('}'), 'fin_cm_keep');
  for (const c of ' "([`') a.ifCmpI('eq', R_C, CH(c), 'fin_cm_after');
  a.ifClassR(C_WORD, R_C, 'fin_cm_after').ifCmpI('ge', R_C, 0x80, 'fin_cm_after');
  a.jmp('fin_cm_cont');
  a.label('fin_cm_inf').call('is_infix').mov(R_T2, R_RET).jmp('fin_cm_after');
  a.label('fin_cm_cont');
  one_(R_T2);
  a.jmp('fin_cm_after');
  a.label('fin_cm_keep');
  one_(R_T);
  a.label('fin_cm_after');
  jz(R_SEMI, 'fin_cm_4');
  one_(R_T);
  a.label('fin_cm_4').mov(R_X, R_H3).alui('and', R_X, CM_EMPTY);
  jz(R_X, 'fin_cm_5');
  jnz(R_T3, 'fin_cm_5');
  one_(R_T);
  a.label('fin_cm_5');
  jz(R_T3, 'fin_cm_6');
  a.mov(R_B, R_IL).call('level_above_base');
  jz(R_RET, 'fin_cm_6');
  one_(R_T);
  a.label('fin_cm_6');
  jnz(R_T, 'fin_cm_7');
  jnz(R_T2, 'fin_cm_7');
  a.mov(R_B, R_T3).call('level_at');
  jnz(R_RET, 'fin_cm_7');
  one_(R_T);
  a.label('fin_cm_7');
  jnz(R_T, 'cd');
  a.ifCmp('lt', R_A, R_CUR, 'fin_cm_8');
  a.ifCmp('ne', R_A, R_CUR, 'F').ifNValid(NEWLINE, 'F');
  jnz(R_T2, 'F');
  emit(NEWLINE);
  a.label('fin_cm_8').mov(R_IL, R_A);
  jz(R_T2, 'cd');
  one_(R_INFIX);

  // can_dedent_*: every one must hold, and DEDENT is the scan's last chance.
  a.label('cd').len(S_PPI, R_T);
  jz(R_T, 'cd_inf');
  a.peek(S_PPI, R_T, 0).ifCmp('ge', R_T, R_IL, 'F');
  a.label('cd_inf');
  jnz(R_INFIX, 'F');
  // R_T input_ends.
  a.eof(R_T);
  jz(R_ARM, 'cd_paren');
  a.mov(R_T, R_FAIL);
  a.label('cd_paren');
  ifParenKind(R_PIPE, 'cd_paren_k');
  a.ifCmpI('ne', R_PIPE, K_BRACE, 'cd_mid');
  a.label('cd_paren_k');
  jz(R_IL, 'cd_mid');
  jz(R_T, 'F');
  a.label('cd_mid').mov(R_X, R_TOP).alui('sar', R_X, 16);
  a.mov(R_T, R_X).alui('and', R_T, MIDLINE);
  jz(R_T, 'cd_last');
  a.mov(R_T, R_X).alui('and', R_T, STRANDED_LINE);
  jnz(R_T, 'cd_last');
  a.len(S_IND, R_T).ifCmpI('le', R_T, 2, 'cd_last');
  a.alui('sub', R_T, 2).getidx(S_IND, R_T2, R_T);
  a.mov(R_T3, R_T2).alui('sar', R_T3, 16).alui('and', R_T3, KIND_MASK);
  a.ifCmpI('eq', R_T3, K_NORMAL, 'cd_mid_k').ifCmpI('ne', R_T3, K_TRY, 'cd_last');
  a.label('cd_mid_k').alui('and', R_T2, 0xffff).ifCmp('gt', R_IL, R_T2, 'F');
  a.label('cd_last').ifCmp('ge', R_IL, R_CUR, 'F');
  jnz(R_BRK, 'F');
  jnz(R_SKP, 'F');
  a.ifNValid(TUPLE_MARKER, 'cd_pop').ifNValid(ERROR_SENTINEL, 'F');
  a.label('cd_pop').call('pop_indent');
  a.len(S_IND, R_T).ifCmpI('le', R_T, 1, 'emit_dedent_popped');
  a.call('top').ifCmp('le', R_IL, R_CUR, 'emit_dedent_popped');
  one_(R_SD);
  a.jmp('emit_dedent_popped');

  // ======================================================================
  // Exits. Both restore the base level a pop may have taken (see State).
  a.label('emit_dedent').call('pop_indent');
  a.label('emit_dedent_popped').const_(R_SYM, DEDENT);
  a.label('T').call('base').emitR(R_SYM);
  a.label('F').call('base').fail();

  a.label('base').len(S_IND, R_H1);
  a.ifCmpI('ne', R_H1, 0, 'base_r');
  a.push(S_IND, R_H1);
  a.label('base_r').ret();

  // ======================================================================
  // Helpers.

  // R_TOP the top entry, R_CUR its column, R_RET its kind (peek_indent_kind:
  // NORMAL when the stack is empty).
  a.label('top').len(S_IND, R_H1);
  jz(R_H1, 'top_empty');
  a.peek(S_IND, R_TOP, 0).mov(R_CUR, R_TOP).alui('and', R_CUR, 0xffff);
  a.mov(R_RET, R_TOP).alui('sar', R_RET, 16).alui('and', R_RET, KIND_MASK).ret();
  a.label('top_empty').const_(R_TOP, 0).const_(R_CUR, 0).const_(R_RET, 0).ret();

  // pop_indent.
  a.label('pop_indent').len(S_IND, R_H1);
  jz(R_H1, 'pop_r');
  a.pop(S_IND, R_H1);
  a.label('pop_r').ret();

  // push_indent(R_A column, R_B kind byte).
  a.label('push_indent').mov(R_H1, R_B).alui('shl', R_H1, 16);
  a.mov(R_H2, R_A).alui('and', R_H2, 0xffff).alu('or', R_H1, R_H2);
  a.push(S_IND, R_H1).ret();

  // top_preproc_is_stray / _structured -> R_RET.
  a.label('pp_stray').const_(R_RET, PP_STRAY).jmp('pp_is');
  a.label('pp_structured').const_(R_RET, PP_STRUCTURED);
  a.label('pp_is').len(S_PPK, R_H1);
  jz(R_H1, 'pp_no');
  a.peek(S_PPK, R_H1, 0).ifCmp('ne', R_H1, R_RET, 'pp_no');
  a.const_(R_RET, 1).ret();
  a.label('pp_no').const_(R_RET, 0).ret();

  // pop_preproc_kind.
  a.label('pop_ppk').len(S_PPK, R_H1);
  jz(R_H1, 'pop_ppk_r');
  a.pop(S_PPK, R_H1);
  a.label('pop_ppk_r').ret();

  // try_dedent_for_preproc -> R_RET (the pop done). Clobbers R_TOP and R_CUR,
  // through `top`.
  a.label('try_dedent_pp').len(S_IND, R_H1);
  jz(R_H1, 'tdp_no');
  a.len(S_PPI, R_H1);
  jz(R_H1, 'tdp_no');
  a.call('top').peek(S_PPI, R_H2, 0);
  a.ifCmp('ge', R_H2, R_CUR, 'tdp_no');
  a.call('pop_indent').const_(R_RET, 1).ret();
  a.label('tdp_no').const_(R_RET, 0).ret();

  // while (lookahead != '\n' && !eof) advance / skip
  a.label('adv_eol').ifEof('adv_eol_r').ifChar(CH('\n'), 'adv_eol_r');
  a.advance().jmp('adv_eol');
  a.label('adv_eol_r').ret();
  a.label('skip_eol').ifEof('skip_eol_r').ifChar(CH('\n'), 'skip_eol_r');
  a.skip().jmp('skip_eol');
  a.label('skip_eol_r').ret();

  // swallow_inactive_region. R_H1 depth.
  a.label('swallow').const_(R_H1, 1);
  a.label('sw_l').call('adv_eol').ifEof('sw_r');
  a.advance();
  a.label('sw_ws').ifChar(CH(' '), 'sw_ws_a').ifChar(CH('\t'), 'sw_ws_a');
  a.ifNChar(CH('\r'), 'sw_hash');
  a.label('sw_ws_a').advance().jmp('sw_ws');
  a.label('sw_hash').ifNChar(CH('#'), 'sw_l').advance();
  a.ifNChar(CH('i'), 'sw_e').advance();
  a.ifNChar(CH('f'), 'sw_l').advance().ifClass(C_WORD, 'sw_l');
  a.alui('add', R_H1, 1).jmp('sw_l');
  a.label('sw_e').ifNChar(CH('e'), 'sw_l').advance();
  advWord('ndif', 'sw_l');
  a.ifClass(C_WORD, 'sw_l').alui('sub', R_H1, 1);
  jnz(R_H1, 'sw_l');
  a.call('adv_eol');
  a.label('sw_r').ret();

  // is_type_application_open_ex -> R_RET, saw_newline in R_B. R_H1
  // angle_depth, R_H2 paren_depth, R_H3 prev_was_caret, R_X after_caret,
  // R_C c.
  a.label('tyapp_ex').const_(R_H1, 1).const_(R_H2, 0).const_(R_H3, 0).const_(R_B, 0);
  a.label('ta_l').ifEof('ta_no').ifCmpI('le', R_H1, 0, 'ta_no');
  a.lookahead(R_C).mov(R_X, R_H3).const_(R_H3, 0);
  a.ifCmpI('eq', R_C, CH('\n'), 'ta_nl').ifCmpI('ne', R_C, CH('\r'), 'ta_plain');
  a.label('ta_nl').const_(R_B, 1).advance().jmp('ta_l');
  a.label('ta_plain').ifNClassR(C_TYARG, R_C, 'ta_po');
  a.ifCmpI('ne', R_C, CH('^'), 'ta_adv');
  a.const_(R_H3, 1);
  a.label('ta_adv').advance().jmp('ta_l');
  a.label('ta_po').ifCmpI('ne', R_C, CH('('), 'ta_pc');
  a.alui('add', R_H2, 1).advance().jmp('ta_l');
  a.label('ta_pc').ifCmpI('ne', R_C, CH(')'), 'ta_ao');
  a.ifCmpI('le', R_H2, 0, 'ta_no');
  a.alui('sub', R_H2, 1).advance().jmp('ta_l');
  a.label('ta_ao').ifCmpI('ne', R_C, CH('<'), 'ta_ac');
  a.alui('add', R_H1, 1).advance().jmp('ta_l');
  a.label('ta_ac').ifCmpI('ne', R_C, CH('>'), 'ta_minus');
  a.alui('sub', R_H1, 1);
  jnz(R_H1, 'ta_adv');
  a.ifCmpI('gt', R_H2, 0, 'ta_no');
  a.const_(R_RET, 1).ret();
  a.label('ta_minus').ifCmpI('ne', R_C, CH('-'), 'ta_no');
  a.advance().ifNChar(CH('>'), 'ta_neg');
  a.advance().jmp('ta_l');
  a.label('ta_neg');
  jnz(R_X, 'ta_neg_d');
  a.ifCmpI('le', R_H2, 0, 'ta_no');
  a.label('ta_neg_d').ifClass(C_DIGIT, 'ta_l');
  a.label('ta_no').const_(R_RET, 0).ret();

  // is_srtp_typar_group_ahead -> R_RET. R_H1 typars.
  a.label('srtp').const_(R_H1, 0);
  a.label('srtp_l');
  blanks('advance');
  a.ifChar(CH('^'), 'srtp_tp').ifNChar(CH("'"), 'srtp_no');
  a.label('srtp_tp').advance().ifNClass(C_WORD, 'srtp_no');
  a.label('srtp_w').advance().ifClass(C_WORD, 'srtp_w');
  a.alui('add', R_H1, 1);
  blanks('advance');
  a.ifNChar(CH('o'), 'srtp_out').advance();
  a.ifNChar(CH('r'), 'srtp_no').advance();
  a.ifClass(C_WORD, 'srtp_no').jmp('srtp_l');
  a.label('srtp_out').ifCmpI('lt', R_H1, 2, 'srtp_no').ifNChar(CH(')'), 'srtp_no');
  a.advance();
  blanks('advance');
  a.ifNChar(CH(':'), 'srtp_no').advance();
  blanks('advance');
  a.ifNChar(CH('('), 'srtp_no');
  a.const_(R_RET, 1).ret();
  a.label('srtp_no').const_(R_RET, 0).ret();

  // scan_n_chars(R_A ch, R_B count) -> R_RET. R_H1 i, R_H2 lookahead.
  a.label('scan_n').markEnd().const_(R_H1, 0);
  a.label('scan_n_l').ifCmp('ge', R_H1, R_B, 'scan_n_y');
  a.lookahead(R_H2).ifCmp('ne', R_H2, R_A, 'scan_n_no');
  a.advance().alui('add', R_H1, 1).jmp('scan_n_l');
  a.label('scan_n_y').markEnd().const_(R_RET, 1).ret();
  a.label('scan_n_no').const_(R_RET, 0).ret();

  // skip_string_in_comment. R_H1 quotes, then c.
  a.label('skip_str').ifNChar(CH('"'), 'ss_reg');
  a.advance().ifNChar(CH('"'), 'ss_r');
  a.advance().const_(R_H1, 0);
  a.label('ss_tq').ifCmpI('ge', R_H1, 3, 'ss_r').ifEof('ss_r');
  a.ifChar(CH('"'), 'ss_tq_q');
  a.const_(R_H1, 0).advance().jmp('ss_tq');
  a.label('ss_tq_q').alui('add', R_H1, 1).advance().jmp('ss_tq');
  a.label('ss_reg').ifEof('ss_r');
  a.lookahead(R_H1).advance();
  a.ifCmpI('eq', R_H1, CH('"'), 'ss_r').ifCmpI('ne', R_H1, CH('\\'), 'ss_reg');
  a.ifEof('ss_r').advance().jmp('ss_reg');
  a.label('ss_r').ret();

  // skip_verbatim_string_in_comment. R_H1 c.
  a.label('skip_verb').ifEof('sv_r');
  a.lookahead(R_H1).advance().ifCmpI('ne', R_H1, CH('"'), 'skip_verb');
  a.ifNChar(CH('"'), 'sv_r').advance().jmp('skip_verb');
  a.label('sv_r').ret();

  // comments_fill_rest_of_line -> R_RET; R_A code_column, R_B code_start,
  // flags OR-ed into R_H3. R_H2 depth, R_X fresh, R_C c.
  a.label('cfill').const_(R_H2, 1).const_(R_X, 1);
  a.label('cf_l').ifCmpI('le', R_H2, 0, 'cf_after');
  a.ifNEof('cf_c');
  a.const_(R_RET, 1).ret();
  a.label('cf_c').lookahead(R_C).skip();
  a.ifCmpI('ne', R_C, CH('('), 'cf_star').ifNChar(CH('*'), 'cf_star');
  a.skip().ifNChar(CH(')'), 'cf_nest');
  a.skip().alui('or', R_H3, CM_STAR_OP).const_(R_X, 0).jmp('cf_l');
  a.label('cf_nest').alui('add', R_H2, 1).const_(R_X, 1).alui('or', R_H3, CM_NESTED).jmp('cf_l');
  a.label('cf_star').ifCmpI('ne', R_C, CH('*'), 'cf_q').ifNChar(CH(')'), 'cf_q');
  a.skip().alui('sub', R_H2, 1);
  jz(R_X, 'cf_stale');
  a.alui('or', R_H3, CM_EMPTY);
  a.label('cf_stale').const_(R_X, 0).jmp('cf_l');
  a.label('cf_q').ifCmpI('ne', R_C, CH('"'), 'cf_at');
  a.alui('or', R_H3, CM_QUOTE).call('skip_str').const_(R_X, 0).jmp('cf_l');
  a.label('cf_at').ifCmpI('ne', R_C, CH('@'), 'cf_other').ifNChar(CH('"'), 'cf_other');
  a.alui('or', R_H3, CM_QUOTE).skip().call('skip_verb').const_(R_X, 0).jmp('cf_l');
  a.label('cf_other').const_(R_X, 0).jmp('cf_l');
  a.label('cf_after');
  blanks('skip');
  a.getColumn(R_A).lookahead(R_B);
  a.ifNChar(CH('('), 'cf_sl');
  a.skip().ifNChar(CH('*'), 'cf_no');
  a.skip().ifChar(CH(')'), 'cf_no');
  a.jmp('cfill');
  a.label('cf_sl').ifNChar(CH('/'), 'cf_end');
  a.skip().ifChar(CH('/'), 'cf_yes');
  a.label('cf_no').const_(R_RET, 0).ret();
  a.label('cf_end').ifEof('cf_yes').ifChar(CH('\n'), 'cf_yes').ifNChar(CH('\r'), 'cf_no');
  a.label('cf_yes').const_(R_RET, 1).ret();

  // is_infix_op_start -> R_RET.
  a.label('is_infix');
  a.ifChar(CH('+'), 'ii_pm').ifChar(CH('-'), 'ii_pm');
  ifIn('*%&=?<>^,', 'ii_yes');
  a.ifChar(CH('/'), 'ii_sl').ifChar(CH('.'), 'ii_dot');
  a.ifChar(CH('!'), 'ii_bang').ifChar(CH(':'), 'ii_colon');
  a.ifChar(CH('o'), 'ii_or');
  a.ifChar(CH('@'), 'ii_at').ifChar(CH('$'), 'ii_at');
  a.jmp('ii_no');
  a.label('ii_pm').skip().ifClass(C_DIGIT, 'ii_no').jmp('ii_yes');
  a.label('ii_sl').skip().ifChar(CH('/'), 'ii_no').jmp('ii_yes');
  a.label('ii_dot').skip().ifChar(CH('.'), 'ii_no').jmp('ii_yes');
  a.label('ii_bang').skip().ifChar(CH('='), 'ii_yes').jmp('ii_no');
  a.label('ii_colon').skip();
  ifIn('=:? >', 'ii_yes');
  a.jmp('ii_no');
  a.label('ii_or').skip().ifNChar(CH('r'), 'ii_no');
  a.skip().ifClass(C_WORD, 'ii_no').jmp('ii_yes');
  a.label('ii_at').skip().ifChar(CH('"'), 'ii_no');
  a.label('ii_yes').const_(R_RET, 1).ret();
  a.label('ii_no').const_(R_RET, 0).ret();

  // scan_leading_word -> R_RET. R_H1 lowercase, R_H2 length.
  a.label('leading_word').const_(R_H1, 1).const_(R_H2, 0).bufClr();
  a.label('lw_l').ifNClass(C_WORDX, 'lw_done');
  a.ifClass(C_LOWER, 'lw_lc').const_(R_H1, 0);
  a.label('lw_lc').ifCmpI('ge', R_H2, 8, 'lw_n');
  a.lookahead(R_RET).bufPush(R_RET);
  a.label('lw_n').alui('add', R_H2, 1).skip().jmp('lw_l');
  a.label('lw_done').const_(R_RET, LW_OTHER);
  jz(R_H1, 'lw_r');
  a.ifCmpI('ge', R_H2, 9, 'lw_r');
  a.const_(R_RET, LW_OR).ifBufEq(S('or'), 'lw_r');
  a.const_(R_RET, LW_LAYOUT);
  bufIn(['and', 'done', 'elif', 'else', 'end', 'in', 'finally', 'then', 'when', 'with'], 'lw_r');
  a.const_(R_RET, LW_MEMBER);
  bufIn(['abstract', 'default', 'member', 'override', 'static', 'val'], 'lw_r');
  a.const_(R_RET, LW_OTHER);
  a.label('lw_r').ret();

  // open_level_above_base_at_or_left_of(R_B column) -> R_RET.
  a.label('level_above_base').len(S_IND, R_H1);
  a.label('lab_l').alui('sub', R_H1, 1).ifCmpI('lt', R_H1, 1, 'lab_no');
  a.getidx(S_IND, R_H2, R_H1).alui('and', R_H2, 0xffff);
  a.ifCmp('gt', R_H2, R_B, 'lab_l');
  a.const_(R_RET, 1).ret();
  a.label('lab_no').const_(R_RET, 0).ret();

  // open_level_at(R_A column, R_B skip_midline) -> R_RET.
  a.label('level_at').len(S_IND, R_H1);
  a.label('la_l').alui('sub', R_H1, 1).ifCmpI('lt', R_H1, 0, 'la_no');
  a.getidx(S_IND, R_H2, R_H1).mov(R_RET, R_H2).alui('and', R_H2, 0xffff);
  a.ifCmp('lt', R_H2, R_A, 'la_no').ifCmp('ne', R_H2, R_A, 'la_l');
  jz(R_B, 'la_yes');
  a.alui('sar', R_RET, 16).alui('and', R_RET, MIDLINE);
  jnz(R_RET, 'la_l');
  a.label('la_yes').const_(R_RET, 1).ret();
  a.label('la_no').const_(R_RET, 0).ret();

  // interface_opens_block -> R_RET. R_H2 length.
  a.label('iface_block');
  blanks('advance');
  a.ifNClass(C_WORD, 'ib_yes');
  a.bufClr().const_(R_H2, 0);
  a.label('ib_l').ifNClass(C_WORD, 'ib_d');
  a.ifCmpI('ge', R_H2, 9, 'ib_n').lookahead(R_H1).bufPush(R_H1);
  a.label('ib_n').alui('add', R_H2, 1).advance().jmp('ib_l');
  a.label('ib_d').ifCmpI('ge', R_H2, 10, 'ib_no');
  bufIn(['end', 'inherit', 'abstract', 'member', 'static', 'override', 'default', 'val', 'new'],
    'ib_yes');
  a.label('ib_no').const_(R_RET, 0).ret();
  a.label('ib_yes').const_(R_RET, 1).ret();

  return {
    entry: 0,
    regPersist: (1 << PERSIST) - 1,
    stacks: [{ persist: true }, { persist: true }, { persist: true }],
    stackInit: [{ stack: S_IND, values: [0] }],
    classes: CLASSES,
    maps: [],
    strings: strings.map((w) => Array.from(Buffer.from(w, 'latin1'))),
    validSets: [],
    jumpTable: [],
    code: a.build(),
  };
}

module.exports = { build };
