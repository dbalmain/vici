// tree-sitter-scala's scanner (0.26.14), hand-compiled to scanner-VM bytecode.
// Each block names the upstream function or scan_impl section it transcribes,
// in upstream order, so the two can be read side by side.
//
// ## State
//
// Upstream serializes seven int16 scalars and then `Array(int16_t) indents`.
// They map to persistent registers 0..6 and persistent stack 0. Four scalars
// default to -1 where VM reset leaves 0, so those registers hold value + 1
// between scans: last_indentation_size, last_column, statement_indent and
// lambda_column (which can also be AFTER_CONTROL_TAIL, -2, stored as -1).
// The scan decodes them on entry and every exit re-encodes them, the false
// exits included, because upstream mutates state before returning false and
// tree-sitter only restores it when it next calls deserialize.
//
// Upstream's serialize gives up (writes 0 bytes) past 505 indents; the VM
// truncates instead. No corpus file comes near.
//
// ## Words
//
// read_word copies an identifier into a char buffer of a per-call size and
// returns -1 when the word is non-ASCII or overflows it. Every caller only
// asks whether the word is one of a fixed list, or is longer than 0. Here the
// VM buffer holds the word when it could be a keyword and is cleared when it
// could not, and the cap is 11 characters, the longest listed word
// (`transparent`). A word too long for upstream's smaller buffer at some call
// site is then compared and matches nothing, which is what -1 does there.
// The one length test that is not membership, `len <= 0` in the automatic
// semicolon's word branch, leads to the same `return true` as a failed match.
//
// Operators collected by read_op_chars and the two inline collectors keep
// their first three characters in the same buffer, with the full length in
// R_OPLEN, so the reserved-sequence tests are IF_BUF_EQ behind
// `R_OPLEN <= 3`.
//
// ## Mutants
//
// Dropping each of the 999 source calls one at a time, 314 removals leave
// every trace unchanged. Every label but one is reached; the exception is
// the second blank run, which is dead upstream too, since every path between
// the two blank loops that consumes input also returns. The survivors by
// kind:
//
// - 54 zero a transient register, which the VM has already zeroed, or one a
//   later path overwrites before reading.
// - 12 drop an ERROR_SENTINEL guard where the guarded path fails anyway
//   during recovery.
// - 26 drop an advance or skip inside a helper that walks to the end of the
//   line or comment. Another branch then consumes the same characters, and
//   the ops string records positions, not which branch moved.
// - 8 drop a 0x7fff mask (ASCII never sets the high bits) or one half of a
//   state encode, which shifts a register's stored value consistently, and
//   the state check is a bijection, not a byte comparison.
// - 214 drop a branch test or data move. These are not individually
//   explained. Many guard cases a later test also rejects, such as the
//   prev == -1 test before a width comparison that -1 already fails. Some
//   will be gaps in the fixtures. This is the least verified part of the port.
'use strict';
const { Asm } = require('../../spike/scanner-vm/asm.js');

const AUTOMATIC_SEMICOLON = 0;
const INDENT = 1;
const OUTDENT = 2;
const COMMA_OUTDENT = 3;
const SIMPLE_STRING_START = 4;
const SIMPLE_STRING_MIDDLE = 5;
const SIMPLE_MULTILINE_STRING_START = 6;
const INTERPOLATED_STRING_MIDDLE = 7;
const INTERPOLATED_MULTILINE_STRING_MIDDLE = 8;
const RAW_STRING_START = 9;
const RAW_STRING_MIDDLE = 10;
const RAW_STRING_MULTILINE_MIDDLE = 11;
const SINGLE_LINE_STRING_END = 12;
const MULTILINE_STRING_END = 13;
const ELSE = 14;
const CATCH = 15;
const FINALLY = 16;
const EXTENDS = 17;
const DERIVES = 18;
const WITH = 19;
const BLOCK_COMMENT = 20;
const SUPPRESS_BLOCK_COMMENT = 21;
const ERROR_SENTINEL = 22;
const COLON_EOL = 23;
const POSTFIX_OP = 24;
const POSTFIX_STAR = 25;
const FLOATING_POINT_WITH_SEPARATORS = 26;
const END_KEYWORD = 27;
const CONTROL_TAIL_GATE = 28;
const XML_TAG_START = 29;
const ERASED_MODIFIER = 30;
const OPEN_MODIFIER = 31;
const OPAQUE_MODIFIER = 32;
const INFIX_MODIFIER = 33;
const TRACKED_MODIFIER = 34;
const TRANSPARENT_MODIFIER = 35;
const INLINE_MODIFIER = 36;
const INTO_MODIFIER = 37;
const UPDATE_MODIFIER = 38;
const CONSUME_MODIFIER = 39;
const USES = 40;
const OP_LEFT_OR = 41;
const OP_LEFT_XOR = 42;
const OP_LEFT_AND = 43;
const OP_LEFT_EQ = 44;
const OP_LEFT_REL = 45;
const OP_LEFT_COLON = 46;
const OP_LEFT_ADD = 47;
const OP_LEFT_MUL = 48;
const OP_LEFT_OTHER = 49;
const OP_NAME = 50;
const USING_DIRECTIVE_START = 51;
const CASE_DEFINITION_KEYWORD = 52;
const DEF_SEMICOLON = 53;
const WILDCARD_BOUND_START = 54;
const WORD_OPERATOR_EOL = 55;
const NAME_GATE = 56;
const CASE_BODY_INDENT = 57;

const CASE_INDENT_FLAG = 0x4000;
const CASE_BODY_FLAG = 0x2000;
const LAMBDA_LINE_FLAG = 0x1000;
const AFTER_CONTROL_TAIL = -2;

// Persistent, in upstream's serialize order. (+1) marks the encoded ones.
const R_LIS = 0;     // last_indentation_size (+1)
const R_LNC = 1;     // last_newline_count
const R_LCOL = 2;    // last_column (+1)
const R_LCHAR = 3;   // last_char
const R_ACE = 4;     // after_colon_eol
const R_SI = 5;      // statement_indent (+1)
const R_LAM = 6;     // lambda_column (+1)
const PERSIST = 7;

// scan_impl's locals. Some are reused once their first owner is dead; the
// comment at each reuse says so.
const R_PREV = 7;    // prev
const R_PREVW = 8;   // prev_width
const R_CBS = 9;     // case_body_start, later case_region_close, ...
const R_INDV = 10;   // indent_valid, later the indent entry, ...
const R_NL = 11;     // newline_count
const R_IND = 12;    // indentation_size
const R_SYM = 13;    // result_symbol, and past_comments before it is set
const R_RET = 14;    // a helper's result
const R_LEN = 15;    // read_word's length (-1: not a keyword)
const R_UT = 16;     // read_word's underscore_tail
const R_T = 17;      // helper scratch
const R_T2 = 18;     // helper scratch
const R_C = 19;      // helper scratch, usually a character
const R_COL = 20;    // a column
const R_W = 21;      // a width
const R_DEPTH = 22;  // scan_rest_of_line's depth, and scan_impl spills
const R_OPLEN = 23;  // operator length
const R_OP0 = 24;    // operator's first character
const R_OP1 = 25;    // operator's second character
const R_X = 26;      // helper scratch
const R_ALONE = 27;  // is_leading_infix_continuation's *alone
const R_A = 28;      // argument
const R_B = 29;      // argument
const R_LS = 30;     // scan_rest_of_line's LineScan, as bits
const R_K = 31;      // scan_impl scratch that survives helper calls

const LS_ENDS = 1;       // ends_conditional
const LS_HASCOND = 2;    // has_conditional_end
const LS_ARROW = 4;      // has_case_arrow
const LS_CLOSES = 8;     // closes_bracket
const LS_GEN = 16;       // generator_first

// check_comment_at_layout's results.
const COMMENT_NONE = 0;
const COMMENT_LEXED = 1;
const COMMENT_ABORT = 2;
const COMMENT_SAME_LINE_CODE = 3;

const CH = (c) => c.codePointAt(0);
const range = (a, b) => [CH(a), CH(b)];
const one = (c) => [CH(c), CH(c)];
const NONASCII = [128, 0x10ffff];

const C_SPACE = 0;      // is_space: ' ' and \t..\r
const C_WORD = 1;       // read_word's run: alnum, _, $
const C_WSTART = 2;     // is_word_start: alpha, _, $
const C_NAMEST = 3;     // name_follows_word: alpha, _, $, `, >127
const C_DIGIT = 4;
const C_OP = 5;         // is_op_char
const C_CLOSESEP = 6;   // is_close_or_separator
const C_XMLST = 7;      // is_xml_name_start: alpha, _, >127
const C_BLANK = 8;      // ' ' and \t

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
const CLASSES = [
  union([9, 13], one(' ')),
  union(ALPHA, range('0', '9'), one('_'), one('$')),
  union(ALPHA, one('_'), one('$')),
  union(ALPHA, one('_'), one('$'), one('`'), NONASCII),
  range('0', '9'),
  union(...'!#%&*+-<=>?@\\^|~:'.split('').map(one)),
  union(...')]},;'.split('').map(one)),
  union(ALPHA, one('_'), NONASCII),
  union(one(' '), one('\t')),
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
  // The buffer equals one of `words` -> R_RET = 1, else 0.
  const retBufIn = (words) => {
    const yes = L('in'), done = L('in_done');
    bufIn(words, yes);
    a.const_(R_RET, 0).jmp(done);
    a.label(yes).const_(R_RET, 1);
    a.label(done);
  };
  // scan_word: falls through when `word` was read whole, else jumps to fail.
  const scanWord = (word, fail) => {
    for (const c of word) a.ifNChar(CH(c), fail).advance();
    a.ifClass(C_WORD, fail);
  };
  // R_OPLEN <= 3 and the buffer is one of `ops` -> jump to t.
  const opIn = (ops, t) => {
    const no = L('opin_no');
    a.ifCmpI('gt', R_OPLEN, 3, no);
    bufIn(ops, t);
    a.label(no);
  };
  // R_LS has `bit` -> t (or, with `not`, lacks it -> t).
  const ifLs = (bit, t, not = false) => {
    a.mov(R_T, R_LS).alui('and', R_T, bit);
    a.ifCmpI(not ? 'eq' : 'ne', R_T, 0, t);
  };
  const atLineEnd = (t) => { a.ifEof(t); a.ifChar(CH('\n'), t); a.ifChar(CH('\r'), t); };
  const callR = (name) => a.call(name);
  // R_d = indent_width(R_s); entries are never -1, prev is checked first.
  const width = (d, s) => a.mov(d, s).alui('and', d, 0x0fff);

  // ======================================================================
  // Entry: decode, then scan_impl in order. T and F are the only exits.
  a.label('entry');
  a.alui('sub', R_LIS, 1).alui('sub', R_LCOL, 1).alui('sub', R_SI, 1).alui('sub', R_LAM, 1);

  // ---- USING_DIRECTIVE_START: the `>` of `//> using` ---------------------
  a.ifNValid(USING_DIRECTIVE_START, 'wild');
  a.ifValid(ERROR_SENTINEL, 'wild');
  a.ifNChar(CH('>'), 'wild');
  a.advance().markEnd().call('adv_blanks');
  scanWord('using', 'F');
  emit(USING_DIRECTIVE_START);

  // ---- WILDCARD_BOUND_START ----------------------------------------------
  a.label('wild');
  a.ifNValid(WILDCARD_BOUND_START, 'setup');
  a.ifValid(ERROR_SENTINEL, 'setup');
  a.label('wild_skip').ifNClass(C_BLANK, 'wild_q');
  a.skip().jmp('wild_skip');
  a.label('wild_q').ifNChar(CH('?'), 'setup');
  a.advance().markEnd().call('adv_blanks');
  a.ifChar(CH('<'), 'wild_rel').ifNChar(CH('>'), 'F');
  a.label('wild_rel').advance();
  a.ifNChar(CH(':'), 'F').advance().call('adv_blanks');
  a.ifNChar(CH('['), 'F');
  emit(WILDCARD_BOUND_START);

  // ---- prev, prev_width, case_body_start, indent_valid, the first blanks --
  a.label('setup');
  a.const_(R_PREV, -1).len(0, R_T).ifCmpI('eq', R_T, 0, 'setup_w');
  a.peek(0, R_PREV, 0);
  a.label('setup_w').const_(R_PREVW, -1).ifCmpI('eq', R_PREV, -1, 'setup_cbs');
  width(R_PREVW, R_PREV);
  a.label('setup_cbs').const_(R_CBS, 0);
  a.ifNValid(CASE_BODY_INDENT, 'setup_iv');
  a.ifValid(ERROR_SENTINEL, 'setup_iv');
  a.ifCmpI('eq', R_PREV, -1, 'setup_iv');
  a.mov(R_T, R_PREV).alui('and', R_T, CASE_INDENT_FLAG).ifCmpI('eq', R_T, 0, 'setup_iv');
  a.const_(R_CBS, 1);
  a.label('setup_iv').mov(R_INDV, R_CBS).ifNValid(INDENT, 'setup_ws');
  a.const_(R_INDV, 1);
  a.label('setup_ws').const_(R_NL, 0).const_(R_IND, 0);
  a.label('ws1').ifNClass(C_SPACE, 'lambda');
  a.ifNChar(CH('\n'), 'ws1_col');
  a.alui('add', R_NL, 1).const_(R_IND, 0).jmp('ws1_skip');
  a.label('ws1_col').alui('add', R_IND, 1);
  a.label('ws1_skip').skip().jmp('ws1');

  // ---- the body of a same-line colon lambda opens a region ----------------
  a.label('lambda');
  a.ifCmpI('lt', R_LAM, 0, 'comma');
  a.ifNValid(INDENT, 'comma');
  a.ifValid(ERROR_SENTINEL, 'comma');
  a.ifCmpI('ne', R_NL, 0, 'comma');
  a.getColumn(R_T);
  width(R_T2, R_LAM);
  a.ifCmp('ne', R_T, R_T2, 'comma');
  a.mov(R_T, R_PREVW).ifCmpI('ge', R_T, 0, 'lambda_w').const_(R_T, 0);
  a.label('lambda_w').alui('or', R_T, LAMBDA_LINE_FLAG);
  a.mov(R_T2, R_LAM).alui('and', R_T2, CASE_INDENT_FLAG).alu('or', R_T, R_T2);
  a.push(0, R_T);
  emit(INDENT);

  // ---- COMMA_OUTDENT ------------------------------------------------------
  a.label('comma');
  a.ifNValid(COMMA_OUTDENT, 'cascade');
  a.ifNChar(CH(','), 'cascade');
  a.ifCmpI('eq', R_PREV, -1, 'cascade');
  a.markEnd();
  a.ifValid(ERROR_SENTINEL, 'comma_pop');
  a.advance();
  a.label('comma_loop').call('adv_blanks');
  atLineEnd('comma_ends');
  a.ifNChar(CH('/'), 'comma_mid');
  a.advance().ifChar(CH('/'), 'comma_ends');
  a.ifNChar(CH('*'), 'comma_mid');
  a.advance().const_(R_B, 0).call('cbb').jmp('comma_loop');
  // !ends_line: unless POSTFIX_OP, the rest of the line must close a bracket.
  a.label('comma_mid').ifValid(POSTFIX_OP, 'comma_pop');
  a.call('scan_rest_of_line');
  ifLs(LS_CLOSES, 'F', true);
  a.jmp('comma_pop');
  a.label('comma_ends');
  a.ifValid(WITH, 'comma_nlc').ifNValid(DERIVES, 'comma_pop');
  a.label('comma_nlc').call('next_line_column');
  a.ifCmp('gt', R_COL, R_PREVW, 'F');
  a.label('comma_pop').len(0, R_T).ifCmpI('eq', R_T, 0, 'comma_emit').pop(0, R_T);
  a.label('comma_emit');
  emit(COMMA_OUTDENT);

  // ---- same-width case region, mid-cascade ---------------------------------
  a.label('cascade');
  a.ifNValid(OUTDENT, 'double');
  a.ifValid(ERROR_SENTINEL, 'double');
  a.ifCmpI('ne', R_NL, 0, 'double');
  a.ifCmpI('eq', R_LIS, -1, 'double');
  // at_case_region_width(prev, last_indentation_size)
  a.ifCmpI('eq', R_PREV, -1, 'double');
  a.mov(R_T, R_PREV).alui('and', R_T, CASE_INDENT_FLAG).ifCmpI('eq', R_T, 0, 'double');
  a.ifCmp('ne', R_LIS, R_PREVW, 'double');
  a.ifNEof('cascade_col');
  a.ifCmpI('ne', R_LCOL, -1, 'double').jmp('cascade_go');
  a.label('cascade_col').getColumn(R_T).ifCmp('ne', R_T, R_LCOL, 'double');
  a.label('cascade_go').markEnd().call('is_case_clause_intro');
  a.ifCmpI('ne', R_RET, 0, 'F');
  a.pop(0, R_T);
  emit(OUTDENT);

  // ---- double outdent, before advancing ------------------------------------
  a.label('double');
  a.ifNValid(OUTDENT, 'double_no');
  a.ifChar(0, 'double_go');
  a.ifCmpI('eq', R_PREV, -1, 'double_lis');
  ifIn(')]}', 'double_go');
  a.label('double_lis').ifCmpI('eq', R_LIS, -1, 'double_no');
  a.ifCmpI('eq', R_PREV, -1, 'double_no');
  a.ifCmp('lt', R_LIS, R_PREVW, 'double_go');
  a.mov(R_T, R_PREV).alui('and', R_T, LAMBDA_LINE_FLAG).ifCmpI('eq', R_T, 0, 'double_no');
  a.ifCmpI('ne', R_NL, 0, 'double_no');
  a.ifNEof('double_col');
  a.ifCmpI('ne', R_LCOL, -1, 'double_no').jmp('double_go');
  a.label('double_col').getColumn(R_T).ifCmp('ne', R_T, R_LCOL, 'double_no');
  a.label('double_go').len(0, R_T).ifCmpI('eq', R_T, 0, 'double_emit').pop(0, R_T);
  a.label('double_emit');
  emit(OUTDENT);
  a.label('double_no').const_(R_LIS, -1);

  // ---- INDENT ---------------------------------------------------------------
  // R_INDV is indent_valid until tested, then indent_geometry, then the entry.
  a.ifCmpI('eq', R_INDV, 0, 'outd');
  a.const_(R_INDV, 1).ifCmp('gt', R_IND, R_PREVW, 'ind_geo');
  a.ifCmpI('eq', R_ACE, 0, 'ind_nogeo').ifCmp('eq', R_IND, R_PREVW, 'ind_geo');
  a.label('ind_nogeo').const_(R_INDV, 0);
  a.label('ind_geo').ifCmpI('eq', R_NL, 0, 'outd');
  a.ifNValid(NAME_GATE, 'ind_close').ifNChar(CH('c'), 'outd');
  a.label('ind_close');
  ifIn('})]', 'outd');
  a.ifCmpI('ne', R_INDV, 0, 'ind_go');
  a.ifCmp('ne', R_IND, R_PREVW, 'outd').ifNChar(CH('/'), 'outd');
  a.label('ind_go').markEnd().call('check_comment_at_layout');
  a.ifCmpI('eq', R_RET, COMMENT_LEXED, 'emit_bc');
  a.ifCmpI('eq', R_RET, COMMENT_ABORT, 'F');
  a.ifCmpI('eq', R_RET, COMMENT_NONE, 'ind_none');
  a.getColumn(R_T).ifCmp('le', R_T, R_PREVW, 'mark_bc');
  a.mov(R_IND, R_T).jmp('ind_entry');
  a.label('ind_none').ifCmpI('eq', R_INDV, 0, 'F');
  a.label('ind_entry').mov(R_INDV, R_IND);
  ifIn('ecfyd', 'ind_word');
  a.ifChar(CH('('), 'ind_paren');
  ifIn('|&', 'ind_infix');
  a.jmp('ind_push');
  a.label('ind_word').call('read_word');
  a.ifNValid(NAME_GATE, 'ind_stop').ifBufEq(S('case'), 'ind_stop').jmp('F');
  a.label('ind_stop');
  bufIn(['else', 'catch', 'finally', 'yield', 'do'], 'ind_stopper');
  a.jmp('ind_end');
  a.label('ind_stopper').ifNValid(CONTROL_TAIL_GATE, 'F');
  bufIn(['else', 'catch', 'finally', 'yield'], 'emit_ctg');
  a.jmp('F');
  a.label('ind_end').ifCmpI('eq', R_ACE, 0, 'ind_case');
  a.ifNValid(AUTOMATIC_SEMICOLON, 'ind_case');
  a.ifBufEq(S('end'), 'ind_end_name').jmp('ind_case');
  a.label('ind_end_name').call('name_follows_word').ifCmpI('eq', R_RET, 0, 'ind_case');
  a.mov(R_SI, R_IND);
  emit(AUTOMATIC_SEMICOLON);
  a.label('ind_case').ifBufEq(S('case'), 'ind_case_def').jmp('ind_push');
  a.label('ind_case_def').call('is_case_definition_word').ifCmpI('ne', R_RET, 0, 'ind_push');
  a.ifCmpI('ne', R_CBS, 0, 'F');
  a.call('scan_rest_of_line');
  ifLs(LS_ARROW, 'ind_push', true);
  a.alui('or', R_INDV, CASE_INDENT_FLAG).jmp('ind_push');
  a.label('ind_paren').ifNValid(INFIX_MODIFIER, 'ind_push');
  a.ifValid(SIMPLE_STRING_START, 'ind_push').jmp('F');
  a.label('ind_infix').ifCmpI('ne', R_ACE, 0, 'ind_push');
  a.call('is_leading_infix').ifCmpI('ne', R_RET, 0, 'F');
  a.label('ind_push').ifCmpI('eq', R_CBS, 0, 'ind_push2');
  a.alui('or', R_INDV, CASE_BODY_FLAG);
  a.label('ind_push2').push(0, R_INDV).mov(R_SI, R_IND);
  a.ifCmpI('ne', R_CBS, 0, 'ind_cbi');
  emit(INDENT);
  a.label('ind_cbi');
  emit(CASE_BODY_INDENT);

  // ---- OUTDENT ----------------------------------------------------------------
  // R_CBS becomes case_region_close and R_INDV lambda_close; R_SYM holds
  // past_comments until the emit, and R_K infix.
  a.label('outd').const_(R_CBS, 0).const_(R_INDV, 0);
  a.ifCmpI('eq', R_NL, 0, 'outd_test');
  a.ifCmpI('eq', R_PREV, -1, 'outd_test');
  a.mov(R_T, R_PREV).alui('and', R_T, CASE_INDENT_FLAG).ifCmpI('eq', R_T, 0, 'outd_lc');
  a.ifCmp('ne', R_IND, R_PREVW, 'outd_lc').const_(R_CBS, 1);
  a.label('outd_lc').mov(R_T, R_PREV).alui('and', R_T, LAMBDA_LINE_FLAG);
  a.ifCmpI('eq', R_T, 0, 'outd_test').const_(R_INDV, 1);
  a.label('outd_test').ifNValid(OUTDENT, 'recover');
  a.ifChar(0, 'outd_go');
  a.ifCmpI('eq', R_NL, 0, 'outd_flags');
  a.ifCmpI('eq', R_PREV, -1, 'outd_flags');
  a.ifCmp('lt', R_IND, R_PREVW, 'outd_go');
  a.label('outd_flags').ifCmpI('ne', R_CBS, 0, 'outd_go');
  a.ifCmpI('eq', R_INDV, 0, 'recover');
  a.label('outd_go').markEnd().const_(R_SYM, 0).call('check_comment_at_layout');
  a.ifCmpI('eq', R_RET, COMMENT_LEXED, 'emit_bc');
  a.ifCmpI('eq', R_RET, COMMENT_NONE, 'outd_save');
  a.ifCmpI('eq', R_RET, COMMENT_SAME_LINE_CODE, 'outd_same');
  // COMMENT_ABORT: only a case body closes before the comment.
  a.ifCmpI('eq', R_PREV, -1, 'F');
  a.mov(R_T, R_PREV).alui('and', R_T, CASE_BODY_FLAG).ifCmpI('eq', R_T, 0, 'F');
  a.call('code_column_past_comments');
  a.ifCmpI('eq', R_COL, -1, 'outd_past');
  a.ifCmp('ge', R_COL, R_PREVW, 'F');
  a.mov(R_IND, R_COL);
  a.label('outd_past').const_(R_SYM, 1).jmp('outd_save');
  a.label('outd_same').getColumn(R_T).ifCmp('ge', R_T, R_PREVW, 'outd_same_bc');
  a.mov(R_IND, R_T).jmp('outd_save');
  a.label('outd_same_bc').mov(R_LNC, R_NL).mov(R_LCOL, R_T);
  a.lookahead(R_LCHAR).alui('and', R_LCHAR, 0x7fff);
  a.jmp('mark_bc');
  a.label('outd_save').mov(R_LIS, R_IND).mov(R_LNC, R_NL);
  a.ifNEof('outd_save_col');
  a.const_(R_LCOL, -1).const_(R_LCHAR, 0).jmp('outd_infix');
  a.label('outd_save_col').getColumn(R_LCOL);
  a.lookahead(R_LCHAR).alui('and', R_LCHAR, 0x7fff);
  a.label('outd_infix').const_(R_ALONE, 0).const_(R_K, 0);
  a.ifChar(0, 'outd_top');
  a.call('is_leading_infix').ifCmpI('eq', R_RET, 0, 'outd_top');
  a.call('scan_rest_of_line');
  ifLs(LS_ENDS, 'outd_top');
  a.const_(R_K, 1);
  // top = size - 1, in R_W; only read when infix, which implies a region.
  a.label('outd_top').len(0, R_W).alui('sub', R_W, 1);
  a.ifCmpI('eq', R_K, 0, 'outd_case');
  a.ifCmpI('ne', R_INDV, 0, 'outd_body');
  a.mov(R_A, R_W).call('region_keeps_operator').ifCmpI('ne', R_RET, 0, 'F');
  a.label('outd_body').ifCmpI('lt', R_W, 1, 'outd_case');
  a.getidx(0, R_T, R_W).alui('and', R_T, CASE_BODY_FLAG).ifCmpI('eq', R_T, 0, 'outd_case');
  a.mov(R_A, R_W).alui('sub', R_A, 1).call('region_keeps_operator');
  a.ifCmpI('ne', R_RET, 0, 'F');
  a.label('outd_case').ifCmpI('eq', R_CBS, 0, 'outd_stop');
  a.ifCmpI('ne', R_INDV, 0, 'outd_stop');
  a.call('is_case_clause_intro').ifCmpI('ne', R_RET, 0, 'F');
  a.label('outd_stop').ifCmpI('eq', R_K, 0, 'outd_pc');
  a.ifCmpI('lt', R_W, 1, 'outd_pc');
  a.mov(R_A, R_W).alui('sub', R_A, 1).getidx(0, R_T, R_A);
  width(R_T, R_T);
  a.ifCmp('ge', R_IND, R_T, 'outd_pc');
  a.call('region_keeps_operator').ifCmpI('eq', R_RET, 0, 'outd_pc');
  a.const_(R_LIS, -1);
  a.label('outd_pc').ifCmpI('eq', R_SYM, 0, 'outd_pop');
  a.const_(R_LIS, -1);
  a.label('outd_pop').len(0, R_T).ifCmpI('eq', R_T, 0, 'outd_emit').pop(0, R_T);
  a.label('outd_emit');
  emit(OUTDENT);

  // ---- recover newline_count from the outdent reset -------------------------
  // R_INDV is line_indent from here on.
  a.label('recover').mov(R_INDV, R_IND);
  a.ifCmpI('le', R_LNC, 0, 'recover_done');
  a.ifNEof('recover_line');
  a.ifCmpI('ne', R_LCOL, -1, 'recover_done');
  a.alu('add', R_NL, R_LNC).jmp('recover_done');
  a.label('recover_line').ifCmpI('ne', R_NL, 0, 'recover_done');
  a.lookahead(R_T).alui('and', R_T, 0x7fff).ifCmp('ne', R_T, R_LCHAR, 'recover_done');
  a.getColumn(R_T).ifCmp('ne', R_T, R_LCOL, 'recover_done');
  a.alu('add', R_NL, R_LNC).mov(R_INDV, R_LCOL);
  a.label('recover_done').const_(R_LNC, 0);

  // ---- END_KEYWORD ------------------------------------------------------------
  a.ifNValid(END_KEYWORD, 'defsemi');
  a.ifValid(ERROR_SENTINEL, 'defsemi');
  a.ifChar(CH('e'), 'endk').ifNChar(CH(';'), 'defsemi');
  a.label('endk').const_(R_K, 1);
  a.label('endk_loop').ifChar(CH(';'), 'endk_semi');
  a.ifNClass(C_SPACE, 'endk_word');
  a.ifNChar(CH('\n'), 'endk_skip').const_(R_K, 1).jmp('endk_skip');
  a.label('endk_semi').const_(R_K, 0);
  a.label('endk_skip').skip().jmp('endk_loop');
  a.label('endk_word').ifCmpI('eq', R_K, 0, 'F');
  scanWord('end', 'F');
  a.call('name_follows_word').ifCmpI('eq', R_RET, 0, 'F');
  a.markEnd();
  emit(END_KEYWORD);

  // ---- DEF_SEMICOLON ------------------------------------------------------------
  a.label('defsemi');
  a.ifNValid(DEF_SEMICOLON, 'asemi');
  a.ifValid(ERROR_SENTINEL, 'asemi');
  a.ifCmpI('eq', R_NL, 0, 'asemi');
  a.ifChar(CH('('), 'defsemi_go').ifChar(CH('['), 'defsemi_go').ifNChar(CH(':'), 'asemi');
  a.label('defsemi_go').markEnd();
  emit(DEF_SEMICOLON);

  // ---- AUTOMATIC_SEMICOLON ------------------------------------------------------
  // R_DEPTH holds the old statement_indent and R_CBS deeper_operand_line,
  // until the first scan_rest_of_line call, which needs neither after it.
  a.label('asemi');
  a.ifNValid(AUTOMATIC_SEMICOLON, 'arms');
  a.ifCmpI('eq', R_NL, 0, 'arms');
  a.markEnd().mov(R_DEPTH, R_SI).mov(R_SI, R_INDV);
  a.const_(R_CBS, 0);
  a.ifCmpI('ne', R_NL, 1, 'as_brace');
  a.ifCmp('le', R_INDV, R_DEPTH, 'as_brace');
  a.ifNValid(POSTFIX_OP, 'as_brace');
  a.ifValid(ERROR_SENTINEL, 'as_brace');
  a.const_(R_CBS, 1);
  a.label('as_brace').ifNChar(CH('{'), 'as_paren');
  a.ifCmpI('ne', R_CBS, 0, 'F');
  a.label('as_paren').ifChar(CH('('), 'as_paren2').ifNChar(CH('['), 'as_dot');
  a.label('as_paren2').ifCmpI('eq', R_CBS, 0, 'as_dot');
  a.ifNValid(OUTDENT, 'as_paren_ctg');
  a.ifCmp('eq', R_DEPTH, R_PREVW, 'F');
  a.label('as_paren_ctg').ifNValid(CONTROL_TAIL_GATE, 'as_dot');
  a.call('scan_rest_of_line');
  ifLs(LS_HASCOND, 'F');
  a.jmp('emit_asemi');
  a.label('as_dot');
  ifIn('.)],', 'F');
  a.ifNChar(CH('}'), 'as_slash');
  a.advance();
  a.label('as_close_loop').call('adv_blanks');
  a.ifChar(CH('}'), 'as_close_adv').ifChar(CH(')'), 'as_close_adv').ifChar(CH(']'), 'as_close_adv');
  a.ifNChar(CH('/'), 'as_close_end');
  a.advance().ifChar(CH('/'), 'F');
  a.ifNChar(CH('*'), 'as_close_end');
  a.advance().const_(R_B, 0).call('cbb').jmp('as_close_loop');
  a.label('as_close_adv').advance().jmp('as_close_loop');
  a.label('as_close_end');
  atLineEnd('F');
  a.jmp('emit_asemi');
  a.label('as_slash').ifNChar(CH('/'), 'as_op');
  a.advance().ifChar(CH('/'), 'F');
  a.ifNChar(CH('*'), 'as_op').ifNValid(BLOCK_COMMENT, 'as_op');
  a.advance().const_(R_B, 0).call('cbb').call('adv_blanks');
  atLineEnd('mark_bc');
  a.mov(R_LNC, R_NL).getColumn(R_LCOL);
  a.lookahead(R_LCHAR).alui('and', R_LCHAR, 0x7fff);
  a.jmp('mark_bc');
  a.label('as_op').ifNClass(C_OP, 'as_tick');
  a.call('read_op_chars').call('is_symbolic_keyword');
  a.ifCmpI('eq', R_RET, 0, 'as_op_operand');
  a.ifCmpI('ne', R_OPLEN, 1, 'F').ifCmpI('ne', R_OP0, CH('@'), 'F');
  a.jmp('emit_asemi');
  a.label('as_op_operand').ifCmpI('ne', R_NL, 1, 'emit_asemi');
  a.ifChar(CH('\n'), 'as_op_next').ifChar(CH('\r'), 'as_op_next');
  a.call('operand_follows').jmp('as_op_test');
  a.label('as_op_next').mov(R_COL, R_IND).call('operand_on_next_line');
  a.label('as_op_test').ifCmpI('ne', R_RET, 0, 'F');
  a.jmp('emit_asemi');
  a.label('as_tick').ifNChar(CH('`'), 'as_word');
  a.ifCmpI('ne', R_NL, 1, 'emit_asemi');
  a.call('is_leading_infix').ifCmpI('ne', R_RET, 0, 'F');
  a.jmp('emit_asemi');
  a.label('as_word').ifNClass(C_WSTART, 'emit_asemi');
  a.call('read_word');
  a.ifCmpI('eq', R_UT, 0, 'as_word_kw').ifNClass(C_OP, 'as_word_kw');
  a.label('as_word_op').ifNClass(C_OP, 'as_word_op_done').advance().jmp('as_word_op');
  a.label('as_word_op_done').ifCmpI('ne', R_NL, 1, 'emit_asemi');
  a.call('operand_follows').ifCmpI('ne', R_RET, 0, 'F');
  a.jmp('emit_asemi');
  a.label('as_word_kw');
  for (const [w, sym, gated] of [['else', ELSE, true], ['catch', CATCH, true],
    ['finally', FINALLY, true], ['extends', EXTENDS, false], ['with', WITH, false],
    ['derives', DERIVES, false], ['uses', USES, false]]) {
    const next = L('as_kw_next'), hit = L('as_kw_hit');
    a.ifBufEq(S(w), hit).jmp(next);
    a.label(hit);
    if (gated) a.ifValid(CONTROL_TAIL_GATE, 'emit_ctg');
    a.ifValid(sym, 'F');
    a.label(next);
  }
  a.ifBufEq(S('match'), 'F');
  a.ifBufEq(S('case'), 'as_case').jmp('emit_asemi');
  a.label('as_case').call('is_case_definition_word').ifCmpI('ne', R_RET, 0, 'emit_asemi');
  a.call('scan_rest_of_line');
  ifLs(LS_ARROW, 'emit_asemi', true);
  ifLs(LS_CLOSES, 'emit_asemi');
  a.jmp('F');
  a.label('emit_asemi');
  emit(AUTOMATIC_SEMICOLON);

  // ---- mid-line closing keyword, soft modifiers, case definitions -----------
  // R_CBS is outdent_arm, R_K the modifier arm, R_DEPTH the case arm.
  a.label('arms').const_(R_CBS, 0);
  a.ifNValid(OUTDENT, 'arms_mod');
  a.ifValid(CONTROL_TAIL_GATE, 'arms_mod');
  a.ifCmpI('ne', R_NL, 0, 'arms_mod');
  a.ifCmpI('eq', R_PREV, -1, 'arms_mod');
  for (const [c, sym] of [['e', ELSE], ['c', CATCH], ['f', FINALLY]]) {
    const next = L('arms_oa');
    a.ifNChar(CH(c), next).ifValid(sym, next).const_(R_CBS, 1);
    a.label(next);
  }
  const SOFT = [['e', 'erased', ERASED_MODIFIER], ['o', 'open', OPEN_MODIFIER],
    ['o', 'opaque', OPAQUE_MODIFIER], ['i', 'infix', INFIX_MODIFIER],
    ['t', 'tracked', TRACKED_MODIFIER], ['t', 'transparent', TRANSPARENT_MODIFIER],
    ['i', 'inline', INLINE_MODIFIER], ['i', 'into', INTO_MODIFIER],
    ['u', 'update', UPDATE_MODIFIER], ['c', 'consume', CONSUME_MODIFIER]];
  a.label('arms_mod').const_(R_K, 0);
  for (const [c, , sym] of SOFT) {
    const next = L('arms_ma');
    a.ifNChar(CH(c), next).ifNValid(sym, next).const_(R_K, 1);
    a.label(next);
  }
  a.const_(R_DEPTH, 0).ifNValid(CASE_DEFINITION_KEYWORD, 'arms_test');
  a.ifNChar(CH('c'), 'arms_test').const_(R_DEPTH, 1);
  a.label('arms_test').ifValid(ERROR_SENTINEL, 'ws2');
  a.mov(R_T, R_CBS).alu('or', R_T, R_K).alu('or', R_T, R_DEPTH).ifCmpI('eq', R_T, 0, 'ws2');
  a.ifCmpI('eq', R_CBS, 0, 'arms_read').markEnd();
  a.label('arms_read').call('read_word');
  a.ifCmpI('eq', R_DEPTH, 0, 'arms_soft').ifBufEq(S('case'), 'arms_cdk').jmp('arms_soft');
  a.label('arms_cdk').markEnd().call('is_case_definition_word');
  a.ifCmpI('eq', R_RET, 0, 'F');
  emit(CASE_DEFINITION_KEYWORD);
  a.label('arms_soft');
  for (const [, w, sym] of SOFT) {
    const next = L('arms_sw'), hit = L('arms_sw_hit');
    a.ifNValid(sym, next).ifBufEq(S(w), hit).jmp(next);
    a.label(hit);
    a.const_(R_SYM, sym).jmp('arms_modifier');
    a.label(next);
  }
  a.ifCmpI('eq', R_CBS, 0, 'F');
  bufIn(['else', 'catch', 'finally'], 'arms_pop');
  a.jmp('F');
  a.label('arms_pop').len(0, R_T).ifCmpI('eq', R_T, 0, 'arms_pop_emit').pop(0, R_T);
  a.label('arms_pop_emit');
  emit(OUTDENT);
  // R_SYM is the modifier; the helpers below leave it alone.
  a.label('arms_modifier').markEnd();
  a.ifCmpI('ne', R_SYM, INLINE_MODIFIER, 'arms_ss');
  a.call('inline_modifier_follows').jmp('arms_follows');
  a.label('arms_ss').ifNValid(XML_TAG_START, 'arms_name').ifNValid(OPEN_MODIFIER, 'arms_name');
  a.call('definition_follows_modifier').jmp('arms_follows');
  a.label('arms_name').call('modifier_name_follows');
  a.label('arms_follows').ifCmpI('eq', R_RET, 0, 'F').jmp('T');

  // ---- second blank run -------------------------------------------------------
  a.label('ws2').ifNClass(C_SPACE, 'xml');
  a.ifNChar(CH('\n'), 'ws2_skip').alui('add', R_NL, 1);
  a.label('ws2_skip').skip().jmp('ws2');

  // ---- XML_TAG_START ----------------------------------------------------------
  a.label('xml');
  a.ifNValid(XML_TAG_START, 'float');
  a.ifValid(ERROR_SENTINEL, 'float');
  a.ifNChar(CH('<'), 'float');
  a.advance().ifNClass(C_XMLST, 'F');
  a.markEnd();
  emit(XML_TAG_START);

  // ---- FLOATING_POINT_WITH_SEPARATORS -----------------------------------------
  a.label('float');
  a.ifNValid(FLOATING_POINT_WITH_SEPARATORS, 'opname');
  a.ifValid(ERROR_SENTINEL, 'opname');
  a.ifNClass(C_DIGIT, 'opname');
  a.jmp('scan_float');

  // ---- OP_NAME after `enum` -----------------------------------------------------
  a.label('opname');
  a.ifNValid(NAME_GATE, 'postfix');
  a.ifNValid(OP_NAME, 'postfix');
  a.ifValid(INDENT, 'postfix');
  a.ifValid(ERROR_SENTINEL, 'postfix');
  a.ifNClass(C_OP, 'postfix');
  a.ifChar(CH('/'), 'postfix');
  a.bufClr().const_(R_OPLEN, 0);
  a.label('opname_loop').ifCmpI('ge', R_OPLEN, 3, 'opname_adv');
  a.lookahead(R_T).bufPush(R_T);
  a.label('opname_adv').alui('add', R_OPLEN, 1).advance();
  a.ifNClass(C_OP, 'opname_end').ifNChar(CH('/'), 'opname_loop');
  a.label('opname_end').ifChar(CH('/'), 'F');
  a.markEnd();
  opIn(['=', '#', '@', '=>', '<-', '<:', '>:', '<%', '?=>', '=>>', ':'], 'F');
  a.label('opname_blank').ifNClass(C_BLANK, 'opname_header').advance().jmp('opname_blank');
  a.label('opname_header');
  ifIn('[{:(\n\r', 'opname_emit');
  a.ifEof('opname_emit');
  a.lookahead(R_T).ifCmpI('lt', R_T, CH('a'), 'F').ifCmpI('gt', R_T, CH('z'), 'F');
  a.call('read_word');
  bufIn(['extends', 'derives'], 'opname_emit');
  a.jmp('F');
  a.label('opname_emit');
  emit(OP_NAME);

  // ---- postfix operators, COLON_EOL, operators ending in `/` -------------------
  a.label('postfix');
  a.ifValid(ERROR_SENTINEL, 'bc');
  a.ifNClass(C_OP, 'bc');
  a.ifNValid(COLON_EOL, 'pf_entry2').ifChar(CH(':'), 'pf_go');
  a.label('pf_entry2').ifValid(POSTFIX_OP, 'pf_go').ifValid(POSTFIX_STAR, 'pf_go');
  a.lookahead(R_C).call('op_left_class').ifValidR(R_A, 'pf_go');
  a.ifNValid(OP_NAME, 'bc');
  a.label('pf_go').call('read_op_chars').markEnd();
  a.ifCmpI('ne', R_OPLEN, 1, 'pf_slash').ifCmpI('ne', R_OP0, CH(':'), 'pf_slash');
  a.ifChar(CH('/'), 'pf_slash');
  // A lone `:`.
  a.const_(R_COL, -1).ifNValid(COLON_EOL, 'F');
  a.call('rest_of_line_is_blank_or_comments').ifCmpI('ne', R_RET, 0, 'pf_colon');
  a.call('colon_lambda_follows').ifCmpI('eq', R_RET, 0, 'F');
  a.label('pf_colon').mov(R_LAM, R_COL);
  emit(COLON_EOL);
  // R_K is op_class.
  a.label('pf_slash').mov(R_C, R_OP0).call('op_left_class').mov(R_K, R_A);
  a.ifNChar(CH('/'), 'pf_postfix');
  a.ifCmpI('lt', R_OPLEN, 2, 'pf_slash_valid');
  a.ifCmpI('ne', R_OP0, CH('#'), 'pf_slash_valid').ifCmpI('eq', R_OP1, CH('!'), 'pf_postfix');
  a.label('pf_slash_valid').ifValidR(R_K, 'pf_slash_go').ifNValid(OP_NAME, 'pf_postfix');
  a.label('pf_slash_go').const_(R_T, 0).const_(R_T2, 0);
  a.label('pf_slash_loop').ifCmpI('ne', R_T2, 0, 'pf_slash_end');
  a.lookahead(R_C);
  a.ifNChar(CH('/'), 'pf_slash_op');
  a.advance().ifChar(CH('/'), 'pf_slash_atc').ifChar(CH('*'), 'pf_slash_atc').jmp('pf_slash_ends');
  a.label('pf_slash_atc').const_(R_T2, 1).jmp('pf_slash_ends');
  a.label('pf_slash_op').ifNClass(C_OP, 'pf_slash_end').advance();
  a.label('pf_slash_ends').const_(R_T, 0).ifCmpI('ne', R_T2, 0, 'pf_slash_loop');
  a.ifCmpI('ne', R_C, CH('/'), 'pf_slash_loop').const_(R_T, 1).jmp('pf_slash_loop');
  a.label('pf_slash_end').ifCmpI('eq', R_T, 0, 'F');
  a.lookahead(R_C).ifCmpI('ge', R_C, 0x80, 'F');
  a.markEnd().mov(R_SYM, R_K).ifValidR(R_K, 'T');
  emit(OP_NAME);
  // R_SYM is postfix_sym from here; every exit is F or T.
  a.label('pf_postfix').const_(R_SYM, POSTFIX_OP);
  a.ifCmpI('ne', R_OPLEN, 1, 'pf_valid').ifCmpI('ne', R_OP0, CH('*'), 'pf_valid');
  a.const_(R_SYM, POSTFIX_STAR);
  a.label('pf_valid').ifNValidR(R_SYM, 'F');
  opIn(['=', '#', '@', '=>', '<-', '<:', '>:', '<%', '?=>', '=>>'], 'F');
  a.call('rest_of_line_is_blank_or_comments').ifCmpI('ne', R_RET, 0, 'pf_eol');
  a.ifClass(C_CLOSESEP, 'T');
  a.ifNChar(CH('='), 'F');
  a.advance().ifClass(C_OP, 'F').jmp('T');
  a.label('pf_eol').call('has_operand').ifCmpI('eq', R_RET, 0, 'T');
  a.ifChar(CH('.'), 'F').ifChar(CH('='), 'F');
  a.ifChar(CH('@'), 'T');
  a.lookahead(R_T).ifCmpI('lt', R_T, CH('a'), 'F').ifCmpI('gt', R_T, CH('z'), 'F');
  a.call('read_word');
  bufIn(['abstract', 'class', 'def', 'enum', 'export', 'final', 'given', 'import',
    'implicit', 'lazy', 'object', 'override', 'package', 'private', 'protected',
    'sealed', 'trait', 'type', 'val', 'var'], 'T');
  a.jmp('F');

  // ---- mid-line block comments --------------------------------------------------
  a.label('bc');
  a.ifNValid(BLOCK_COMMENT, 'sstart');
  a.ifNChar(CH('/'), 'sstart');
  a.ifValid(ERROR_SENTINEL, 'bc_go');
  for (const s of [SUPPRESS_BLOCK_COMMENT, SIMPLE_STRING_MIDDLE, INTERPOLATED_STRING_MIDDLE,
    RAW_STRING_MIDDLE, RAW_STRING_MULTILINE_MIDDLE, INTERPOLATED_MULTILINE_STRING_MIDDLE,
    MULTILINE_STRING_END]) a.ifValid(s, 'sstart');
  a.label('bc_go').advance().ifNChar(CH('*'), 'F');
  a.advance().const_(R_B, 0).call('cbb').jmp('mark_bc');

  // ---- string starts ---------------------------------------------------------------
  a.label('sstart');
  a.ifNValid(SIMPLE_STRING_START, 'rstart');
  a.ifNChar(CH('"'), 'rstart');
  a.advance().markEnd();
  a.ifNChar(CH('"'), 'sstart_one');
  a.advance().ifNChar(CH('"'), 'sstart_one');
  a.advance().markEnd();
  emit(SIMPLE_MULTILINE_STRING_START);
  a.label('sstart_one');
  emit(SIMPLE_STRING_START);
  a.label('rstart');
  a.ifNValid(RAW_STRING_START, 'smid');
  a.ifNChar(CH('r'), 'smid');
  a.advance().ifNChar(CH('a'), 'smid');
  a.advance().ifNChar(CH('w'), 'smid');
  a.advance().ifNChar(CH('"'), 'smid');
  a.markEnd();
  emit(RAW_STRING_START);

  // ---- string content: R_A is_multiline, R_B the mode (0 simple, 1 interpolated, 2 raw)
  a.label('smid');
  for (const [sym, ml, mode] of [[SIMPLE_STRING_MIDDLE, 0, 0], [INTERPOLATED_STRING_MIDDLE, 0, 1],
    [RAW_STRING_MIDDLE, 0, 2], [RAW_STRING_MULTILINE_MIDDLE, 1, 2],
    [INTERPOLATED_MULTILINE_STRING_MIDDLE, 1, 1], [MULTILINE_STRING_END, 1, 0]]) {
    const next = L('smid');
    a.ifNValid(sym, next).const_(R_A, ml).const_(R_B, mode).jmp('scan_string_content');
    a.label(next);
  }

  // ---- same-width case region -------------------------------------------------------
  a.ifNValid(INDENT, 'gate');
  a.ifValid(ERROR_SENTINEL, 'gate');
  a.ifCmpI('eq', R_NL, 0, 'gate');
  a.ifNChar(CH('c'), 'gate');
  a.ifCmpI('eq', R_PREV, -1, 'gate');
  a.ifCmp('ne', R_IND, R_PREVW, 'gate');
  a.markEnd().call('is_case_clause_intro').ifCmpI('eq', R_RET, 0, 'swc_catch');
  a.mov(R_T, R_IND).alui('or', R_T, CASE_INDENT_FLAG).push(0, R_T);
  emit(INDENT);
  a.label('swc_catch').ifNValid(CONTROL_TAIL_GATE, 'F');
  scanWord('tch', 'F');
  a.jmp('emit_ctg');

  // ---- CONTROL_TAIL_GATE and WORD_OPERATOR_EOL -------------------------------------
  // R_CBS is gate, R_K word_op.
  a.label('gate').const_(R_CBS, 0).ifNValid(CONTROL_TAIL_GATE, 'gate_wo').const_(R_CBS, 1);
  a.label('gate_wo').const_(R_K, 0);
  a.ifNValid(WORD_OPERATOR_EOL, 'gate_test');
  a.ifCmpI('ne', R_NL, 0, 'gate_test');
  a.ifCmpI('le', R_IND, 0, 'gate_test');
  a.ifValid(SIMPLE_STRING_START, 'gate_test');
  a.ifValid(NAME_GATE, 'gate_test');
  a.const_(R_K, 1);
  a.label('gate_test').mov(R_T, R_CBS).alu('or', R_T, R_K).ifCmpI('eq', R_T, 0, 'sip75');
  a.ifValid(ERROR_SENTINEL, 'sip75');
  a.ifClass(C_WSTART, 'gate_go').ifNChar(CH('`'), 'sip75');
  a.label('gate_go').markEnd();
  a.ifNChar(CH('`'), 'gate_word');
  a.ifCmpI('eq', R_K, 0, 'F');
  a.advance();
  a.label('gate_tick').ifChar(CH('`'), 'gate_tick_end');
  atLineEnd('F');
  a.advance().jmp('gate_tick');
  a.label('gate_tick_end').advance().jmp('gate_mark');
  a.label('gate_word').call('read_word');
  bufIn(['catch', 'else', 'finally', 'then', 'yield'], 'gate_tail');
  a.ifCmpI('eq', R_K, 0, 'F');
  bufIn(['abstract', 'case', 'catch', 'class', 'def', 'derives', 'do', 'else', 'end',
    'enum', 'export', 'extends', 'false', 'final', 'finally', 'for', 'forSome', 'given',
    'if', 'implicit', 'import', 'lazy', 'macro', 'match', 'new', 'null', 'object',
    'override', 'package', 'private', 'protected', 'return', 'sealed', 'super', 'then',
    'this', 'throw', 'trait', 'true', 'try', 'type', 'val', 'var', 'while', 'with',
    'yield', '_'], 'F');
  a.ifCmpI('eq', R_UT, 0, 'gate_nonascii');
  a.label('gate_ut').ifNClass(C_OP, 'gate_nonascii').advance().jmp('gate_ut');
  a.label('gate_nonascii').lookahead(R_T).ifCmpI('gt', R_T, 127, 'F').jmp('gate_mark');
  a.label('gate_tail').ifCmpI('eq', R_CBS, 0, 'F').jmp('emit_ctg');
  a.label('gate_mark').markEnd();
  a.call('rest_of_line_is_blank_or_comments').ifCmpI('eq', R_RET, 0, 'F');
  a.ifChar(CH('\n'), 'gate_cr').ifNChar(CH('\r'), 'F');
  a.label('gate_cr').ifNChar(CH('\r'), 'gate_lf').advance();
  a.label('gate_lf').ifNChar(CH('\n'), 'gate_width').advance();
  a.label('gate_width').const_(R_W, 0);
  a.label('gate_width_loop').ifNClass(C_BLANK, 'gate_next').advance().alui('add', R_W, 1).jmp('gate_width_loop');
  a.label('gate_next');
  atLineEnd('F');
  a.ifCmp('lt', R_W, R_PREVW, 'F');
  a.call('has_operand').ifCmpI('eq', R_RET, 0, 'F');
  ifIn('.=@', 'F');
  a.lookahead(R_T).ifCmpI('lt', R_T, CH('a'), 'gate_emit').ifCmpI('gt', R_T, CH('z'), 'gate_emit');
  a.call('read_word');
  bufIn(['abstract', 'case', 'catch', 'class', 'def', 'derives', 'do', 'else', 'end',
    'enum', 'export', 'extends', 'final', 'finally', 'forSome', 'given', 'implicit',
    'import', 'lazy', 'match', 'object', 'override', 'package', 'private', 'protected',
    'sealed', 'then', 'trait', 'type', 'val', 'var', 'with', 'yield'], 'F');
  a.label('gate_emit');
  emit(WORD_OPERATOR_EOL);

  // ---- a case clause as a partial function (SIP-75) --------------------------------
  a.label('sip75');
  a.ifNValid(INDENT, 'F');
  a.ifValid(ERROR_SENTINEL, 'F');
  a.ifCmpI('ne', R_NL, 0, 'F');
  a.ifNChar(CH('c'), 'F');
  a.ifCmpI('eq', R_LAM, AFTER_CONTROL_TAIL, 'F');
  a.markEnd().call('is_case_clause_intro').ifCmpI('eq', R_RET, 0, 'F');
  a.call('scan_rest_of_line');
  ifLs(LS_ARROW, 'F', true);
  ifLs(LS_GEN, 'F');
  a.mov(R_T, R_PREVW).ifCmpI('ge', R_T, 0, 'sip75_w').const_(R_T, 0);
  a.label('sip75_w').alui('or', R_T, LAMBDA_LINE_FLAG | CASE_INDENT_FLAG).push(0, R_T);
  emit(INDENT);

  // ======================================================================
  // Shared tails.
  a.label('emit_ctg');
  emit(CONTROL_TAIL_GATE);
  // finish_block_comment, for paths that have not yet marked the end.
  a.label('mark_bc').markEnd();
  a.label('emit_bc');
  emit(BLOCK_COMMENT);

  // The scan() wrapper's bookkeeping on a true return, then re-encode.
  a.label('T');
  a.ifCmpI('ne', R_SYM, COLON_EOL, 'T_other').const_(R_ACE, 1).jmp('T_enc');
  a.label('T_other').ifCmpI('eq', R_SYM, BLOCK_COMMENT, 'T_enc');
  a.const_(R_ACE, 0).const_(R_LAM, -1);
  a.ifCmpI('ne', R_SYM, CONTROL_TAIL_GATE, 'T_enc').const_(R_LAM, AFTER_CONTROL_TAIL);
  a.label('T_enc');
  a.alui('add', R_LIS, 1).alui('add', R_LCOL, 1).alui('add', R_SI, 1).alui('add', R_LAM, 1);
  a.emitR(R_SYM);
  a.label('F');
  a.alui('add', R_LIS, 1).alui('add', R_LCOL, 1).alui('add', R_SI, 1).alui('add', R_LAM, 1);
  a.fail();

  // ======================================================================
  // Helpers. Each returns through R_RET unless noted, and uses only R_T,
  // R_T2, R_C, R_X and its own named outputs as scratch.

  // advance_past_blanks
  a.label('adv_blanks').const_(R_RET, 0);
  a.label('ab_loop').ifNClass(C_BLANK, 'ab_ret').advance().const_(R_RET, 1).jmp('ab_loop');
  a.label('ab_ret').ret();

  // consume_block_comment_body_ex(lexer, stop_at_newline = R_B)
  a.label('cbb').const_(R_T, 1);
  a.label('cbb_loop').ifCmpI('le', R_T, 0, 'cbb_closed');
  a.ifEof('cbb_open');
  a.ifCmpI('eq', R_B, 0, 'cbb_body').ifChar(CH('\n'), 'cbb_open');
  a.label('cbb_body').ifNChar(CH('/'), 'cbb_star');
  a.advance().ifNChar(CH('*'), 'cbb_loop');
  a.advance().alui('add', R_T, 1).jmp('cbb_loop');
  a.label('cbb_star').ifNChar(CH('*'), 'cbb_other');
  a.advance().ifNChar(CH('/'), 'cbb_loop');
  a.advance().alui('sub', R_T, 1).jmp('cbb_loop');
  a.label('cbb_other').advance().jmp('cbb_loop');
  a.label('cbb_closed').const_(R_RET, 1).ret();
  a.label('cbb_open').const_(R_RET, 0).ret();

  // read_word: the word into the buffer (cleared when it cannot be a
  // keyword), R_LEN as upstream's return, R_UT the underscore tail.
  a.label('read_word').bufClr().const_(R_LEN, 0).const_(R_T, 0).const_(R_X, 0).const_(R_C, 0);
  a.label('rw_loop').ifNClass(C_WORD, 'rw_done');
  a.lookahead(R_C);
  a.ifCmpI('gt', R_C, 127, 'rw_nk').ifCmpI('ge', R_LEN, 11, 'rw_nk');
  a.bufPush(R_C).alui('add', R_LEN, 1).jmp('rw_next');
  a.label('rw_nk').const_(R_X, 1);
  a.label('rw_next').alui('add', R_T, 1).advance().jmp('rw_loop');
  a.label('rw_done').const_(R_UT, 0).ifCmpI('le', R_T, 1, 'rw_nkchk');
  a.ifCmpI('ne', R_C, CH('_'), 'rw_nkchk').const_(R_UT, 1);
  a.label('rw_nkchk').ifCmpI('eq', R_X, 0, 'rw_ret').bufClr().const_(R_LEN, -1);
  a.label('rw_ret').ret();

  // skip_blanks_and_block_comments, then name_follows_word's test.
  a.label('name_follows_word');
  a.label('nfw_loop').call('adv_blanks');
  a.ifNChar(CH('/'), 'nfw_test');
  a.advance().ifNChar(CH('*'), 'nfw_test');
  a.advance().const_(R_B, 0).call('cbb').jmp('nfw_loop');
  a.label('nfw_test').const_(R_RET, 1).ifClass(C_NAMEST, 'nfw_ret').const_(R_RET, 0);
  a.label('nfw_ret').ret();

  // word_is_expression_tail, and its negation modifier_word_allowed (also
  // operand_word_allowed).
  const EXPRESSION_TAILS = ['match', 'catch', 'finally', 'else', 'then', 'do', 'yield',
    'while', 'with', 'extends'];
  a.label('word_allowed').call('read_word');
  a.const_(R_RET, 0);
  bufIn(EXPRESSION_TAILS, 'wa_ret');
  a.const_(R_RET, 1);
  a.label('wa_ret').ret();

  // modifier_name_follows
  a.label('modifier_name_follows').call('name_follows_word');
  a.ifCmpI('eq', R_RET, 0, 'mnf_ret').call('word_allowed');
  a.label('mnf_ret').ret();

  // definition_follows_modifier
  a.label('definition_follows_modifier');
  a.label('dfm_loop').call('name_follows_word').ifCmpI('eq', R_RET, 0, 'dfm_ret');
  a.call('read_word');
  a.const_(R_RET, 1);
  bufIn(['def', 'val', 'var', 'type', 'given', 'class', 'object', 'trait', 'enum', 'case',
    'abstract', 'final', 'sealed', 'implicit', 'lazy', 'override', 'private', 'protected',
    'inline'], 'dfm_ret');
  bufIn(['erased', 'open', 'opaque', 'infix', 'tracked', 'transparent', 'into', 'update',
    'consume'], 'dfm_loop');
  a.const_(R_RET, 0);
  a.label('dfm_ret').ret();

  // inline_modifier_follows
  a.label('inline_modifier_follows').call('name_follows_word');
  a.ifCmpI('eq', R_RET, 0, 'imf_scrut').call('word_allowed').ret();
  a.label('imf_scrut').const_(R_RET, 1).ifClass(C_DIGIT, 'imf_ret');
  ifIn('"\'({-', 'imf_ret');
  a.const_(R_RET, 0).ifChar(CH('\n'), 'imf_ws').ifNChar(CH('\r'), 'imf_ret');
  a.label('imf_ws').ifNClass(C_SPACE, 'imf_word').advance().jmp('imf_ws');
  a.label('imf_word').call('read_word');
  retBufIn(['def', 'val', 'var', 'type', 'given', 'class', 'object', 'trait', 'enum',
    'final', 'lazy', 'override', 'private', 'protected', 'sealed', 'abstract', 'implicit']);
  a.label('imf_ret').ret();

  // is_case_definition_word
  a.label('is_case_definition_word').call('adv_blanks').call('read_word');
  retBufIn(['class', 'object']);
  a.ret();

  // is_case_clause_intro
  a.label('is_case_clause_intro');
  scanWord('case', 'icci_no');
  a.call('is_case_definition_word');
  a.ifCmpI('ne', R_RET, 0, 'icci_no').const_(R_RET, 1).ret();
  a.label('icci_no').const_(R_RET, 0).ret();

  // check_comment_at_layout -> R_RET, a COMMENT_* value. A LEXED result has
  // marked the end already.
  a.label('check_comment_at_layout').const_(R_RET, COMMENT_NONE);
  a.ifNChar(CH('/'), 'ccl_ret');
  a.advance();
  a.ifNChar(CH('*'), 'ccl_abort').ifNValid(BLOCK_COMMENT, 'ccl_abort');
  a.advance();
  a.label('ccl_loop').const_(R_B, 0).call('cbb').call('adv_blanks');
  atLineEnd('ccl_lexed');
  a.const_(R_RET, COMMENT_SAME_LINE_CODE).ifNChar(CH('/'), 'ccl_ret');
  a.advance().ifNChar(CH('*'), 'ccl_line');
  a.advance().jmp('ccl_loop');
  a.label('ccl_line').const_(R_RET, COMMENT_SAME_LINE_CODE).ifNChar(CH('/'), 'ccl_ret');
  a.label('ccl_line_loop').ifEof('ccl_lexed').ifChar(CH('\n'), 'ccl_lexed');
  a.advance().jmp('ccl_line_loop');
  a.label('ccl_lexed').markEnd().const_(R_RET, COMMENT_LEXED).ret();
  a.label('ccl_abort').const_(R_RET, COMMENT_ABORT).ifChar(CH('/'), 'ccl_ret').ifChar(CH('*'), 'ccl_ret');
  a.const_(R_RET, COMMENT_NONE);
  a.label('ccl_ret').ret();

  // code_column_past_comments -> R_COL
  a.label('code_column_past_comments');
  a.label('cpc_loop').ifNChar(CH('*'), 'cpc_line');
  a.advance().const_(R_B, 0).call('cbb').jmp('cpc_space');
  a.label('cpc_line').ifEof('cpc_space').ifChar(CH('\n'), 'cpc_space').advance().jmp('cpc_line');
  a.label('cpc_space').ifEof('cpc_eof').ifNClass(C_SPACE, 'cpc_col').advance().jmp('cpc_space');
  a.label('cpc_col').getColumn(R_COL).ifNChar(CH('/'), 'cpc_ret');
  a.advance().ifChar(CH('/'), 'cpc_loop').ifChar(CH('*'), 'cpc_loop');
  a.label('cpc_ret').ret();
  a.label('cpc_eof').const_(R_COL, -1).ret();

  // skip_delimited(lexer, close = R_A, escapes = R_B)
  a.label('skip_delimited');
  a.label('sd_loop').ifEof('sd_end').ifChar(CH('\n'), 'sd_end');
  a.lookahead(R_T).ifCmp('eq', R_T, R_A, 'sd_end');
  a.ifCmpI('eq', R_B, 0, 'sd_adv').ifNChar(CH('\\'), 'sd_adv').advance();
  a.label('sd_adv').advance().jmp('sd_loop');
  a.label('sd_end').lookahead(R_T).ifCmp('ne', R_T, R_A, 'sd_ret').advance();
  a.label('sd_ret').ret();

  // skip_char_or_quote_tail -> R_RET
  a.label('skip_char_or_quote_tail').const_(R_RET, 0);
  a.ifNChar(CH('\\'), 'scq_plain');
  a.advance().ifEof('scq_esc_q').ifChar(CH('\n'), 'scq_esc_q').advance();
  a.label('scq_esc_q').ifNChar(CH('\''), 'scq_ret').advance().ret();
  a.label('scq_plain').ifEof('scq_ret').ifChar(CH('\n'), 'scq_ret');
  a.lookahead(R_RET).advance().ifNChar(CH('\''), 'scq_ret');
  a.advance().const_(R_RET, 0);
  a.label('scq_ret').ret();

  // rest_of_line_is_blank_or_comments
  a.label('rest_of_line_is_blank_or_comments');
  a.label('rlb_loop').call('adv_blanks');
  a.const_(R_RET, 1);
  atLineEnd('rlb_ret');
  a.const_(R_RET, 0).ifNChar(CH('/'), 'rlb_ret');
  a.advance().ifNChar(CH('/'), 'rlb_block');
  a.const_(R_RET, 1);
  a.label('rlb_line').ifEof('rlb_ret').ifChar(CH('\n'), 'rlb_ret').advance().jmp('rlb_line');
  a.label('rlb_block').ifNChar(CH('*'), 'rlb_ret');
  a.advance().const_(R_B, 1).call('cbb').ifCmpI('ne', R_RET, 0, 'rlb_loop');
  a.const_(R_RET, 1);
  a.label('rlb_ret').ret();

  // colon_lambda_follows(lexer, prev_width, same_line, &body_column = R_COL)
  a.label('colon_lambda_follows').const_(R_COL, -1);
  a.ifNChar(CH('c'), 'clf_bracket');
  a.getColumn(R_W).call('read_word').ifBufEq(S('case'), 'clf_case').jmp('clf_arrow');
  a.label('clf_case').mov(R_COL, R_W).alui('or', R_COL, CASE_INDENT_FLAG).const_(R_RET, 1).ret();
  a.label('clf_bracket').ifChar(CH('('), 'clf_paren').ifNChar(CH('['), 'clf_word');
  a.const_(R_A, CH('[')).const_(R_B, CH(']')).jmp('clf_depth');
  a.label('clf_paren').const_(R_A, CH('(')).const_(R_B, CH(')'));
  a.label('clf_depth').const_(R_W, 0);
  a.label('clf_depth_loop').lookahead(R_T).ifCmp('ne', R_T, R_A, 'clf_close');
  a.alui('add', R_W, 1).jmp('clf_depth_adv');
  a.label('clf_close').ifCmp('ne', R_T, R_B, 'clf_depth_adv').alui('sub', R_W, 1);
  a.label('clf_depth_adv').advance().ifCmpI('le', R_W, 0, 'clf_arrow');
  a.ifNEof('clf_depth_loop').jmp('clf_arrow');
  a.label('clf_word').ifClass(C_WSTART, 'clf_read');
  a.const_(R_RET, 0).ret();
  a.label('clf_read').call('read_word');
  a.label('clf_arrow').call('adv_blanks');
  a.ifNChar(CH('?'), 'clf_arrow2').advance();
  a.label('clf_arrow2').ifNChar(0x21d2, 'clf_ascii').advance().jmp('clf_after');
  a.label('clf_ascii').const_(R_RET, 0).ifNChar(CH('='), 'clf_ret');
  a.advance().ifNChar(CH('>'), 'clf_ret');
  a.advance();
  a.label('clf_after').const_(R_RET, 0).ifClass(C_OP, 'clf_ret');
  a.call('rest_of_line_is_blank_or_comments').ifCmpI('ne', R_RET, 0, 'clf_lines');
  a.ifNValid(AUTOMATIC_SEMICOLON, 'clf_ret').ifNValid(POSTFIX_OP, 'clf_ret');
  a.getColumn(R_COL).const_(R_RET, 1).ret();
  a.label('clf_lines').const_(R_RET, 1).ifEof('clf_ret');
  a.ifNChar(CH('\r'), 'clf_lf').advance();
  a.label('clf_lf').const_(R_RET, 0).ifNChar(CH('\n'), 'clf_ret');
  a.advance().const_(R_W, 0);
  a.label('clf_w').ifNClass(C_BLANK, 'clf_wdone').advance().alui('add', R_W, 1).jmp('clf_w');
  a.label('clf_wdone');
  atLineEnd('clf_lines');
  a.const_(R_RET, 1).ifCmp('gt', R_W, R_PREVW, 'clf_ret').const_(R_RET, 0);
  a.label('clf_ret').ret();

  // has_operand
  a.label('has_operand');
  a.label('ho_loop').const_(R_RET, 0).ifEof('ho_ret');
  a.ifNClass(C_SPACE, 'ho_slash').advance().jmp('ho_loop');
  a.label('ho_slash').ifChar(CH('/'), 'ho_comment');
  a.ifClass(C_CLOSESEP, 'ho_ret').const_(R_RET, 1).ret();
  a.label('ho_comment').advance().ifNChar(CH('/'), 'ho_block');
  a.label('ho_line').ifEof('ho_loop').ifChar(CH('\n'), 'ho_loop').advance().jmp('ho_line');
  a.label('ho_block').const_(R_RET, 1).ifNChar(CH('*'), 'ho_ret');
  a.advance().const_(R_B, 0).call('cbb').jmp('ho_loop');
  a.label('ho_ret').ret();

  // read_op_chars: first three in the buffer, R_OP0/R_OP1, length in R_OPLEN.
  a.label('read_op_chars').bufClr().const_(R_OPLEN, 0);
  a.label('roc_loop').ifNClass(C_OP, 'roc_ret');
  a.ifCmpI('ge', R_OPLEN, 3, 'roc_adv');
  a.lookahead(R_T).bufPush(R_T);
  a.ifCmpI('ne', R_OPLEN, 0, 'roc_op1').mov(R_OP0, R_T);
  a.label('roc_op1').ifCmpI('ne', R_OPLEN, 1, 'roc_adv').mov(R_OP1, R_T);
  a.label('roc_adv').alui('add', R_OPLEN, 1).advance().jmp('roc_loop');
  a.label('roc_ret').ret();

  // is_symbolic_keyword, over read_op_chars' result.
  a.label('is_symbolic_keyword').const_(R_RET, 1);
  opIn(['=', ':', '#', '@', '=>', '<-', '<:', '<%', '>:', '?=>', '=>>'], 'isk_ret');
  a.const_(R_RET, 0);
  a.label('isk_ret').ret();

  // is_unary_op
  a.label('is_unary_op').const_(R_RET, 1);
  opIn(['-', '+', '~', '!'], 'iuo_ret');
  a.const_(R_RET, 0);
  a.label('iuo_ret').ret();

  // operand_follows
  a.label('operand_follows').call('adv_blanks').ifCmpI('eq', R_RET, 0, 'of_ret');
  a.call('has_operand').ifCmpI('eq', R_RET, 0, 'of_ret');
  a.ifNClass(C_OP, 'of_word');
  a.call('read_op_chars').call('is_unary_op').ret();
  a.label('of_word').call('word_allowed');
  a.label('of_ret').ret();

  // operand_on_next_line(lexer, op_column = R_COL)
  a.label('operand_on_next_line');
  a.ifNChar(CH('\r'), 'onl_lf').advance();
  a.label('onl_lf').ifNChar(CH('\n'), 'onl_w0').advance();
  a.label('onl_w0').const_(R_W, 0);
  a.label('onl_w').ifNClass(C_BLANK, 'onl_test').advance().alui('add', R_W, 1).jmp('onl_w');
  a.label('onl_test').const_(R_RET, 0);
  atLineEnd('onl_ret');
  a.ifCmp('lt', R_W, R_COL, 'onl_ret');
  a.call('has_operand').ifCmpI('eq', R_RET, 0, 'onl_ret');
  a.ifNClass(C_OP, 'onl_word');
  a.call('read_op_chars').call('is_unary_op').ret();
  a.label('onl_word').call('word_allowed');
  a.label('onl_ret').ret();

  // is_leading_infix_continuation -> R_RET, and R_ALONE always written.
  a.label('is_leading_infix').const_(R_ALONE, 0);
  a.ifNClass(C_OP, 'ili_tick');
  a.getColumn(R_COL).call('read_op_chars').call('is_symbolic_keyword');
  a.ifCmpI('ne', R_RET, 0, 'ili_no');
  a.ifChar(CH('\n'), 'ili_alone').ifChar(CH('\r'), 'ili_alone');
  a.call('operand_follows').ret();
  a.label('ili_alone').const_(R_ALONE, 1).call('operand_on_next_line').ret();
  a.label('ili_tick').ifNChar(CH('`'), 'ili_no');
  a.advance();
  a.label('ili_tick_loop').ifChar(CH('`'), 'ili_tick_end').ifEof('ili_no').advance().jmp('ili_tick_loop');
  a.label('ili_tick_end').advance().call('operand_follows').ret();
  a.label('ili_no').const_(R_RET, 0).ret();

  // region_keeps_operator(scanner, index = R_A, width = indentation_size, alone)
  a.label('region_keeps_operator').getidx(0, R_T, R_A);
  a.const_(R_T2, -1).ifCmpI('lt', R_A, 1, 'rko_test');
  a.mov(R_X, R_A).alui('sub', R_X, 1).getidx(0, R_T2, R_X);
  width(R_T2, R_T2);
  a.label('rko_test').const_(R_RET, 1).ifCmpI('ne', R_ALONE, 0, 'rko_outer');
  a.alui('and', R_T, CASE_INDENT_FLAG | CASE_BODY_FLAG).ifCmpI('eq', R_T, 0, 'rko_ret');
  a.label('rko_outer').ifCmp('gt', R_IND, R_T2, 'rko_ret').const_(R_RET, 0);
  a.label('rko_ret').ret();

  // scan_rest_of_line -> R_LS
  a.label('scan_rest_of_line').const_(R_DEPTH, 0).const_(R_LS, 0);
  const clearEnds = () => a.alui('and', R_LS, ~LS_ENDS);
  a.label('srl_loop');
  atLineEnd('srl_ret');
  a.lookahead(R_X);
  a.ifClass(C_BLANK, 'srl_adv');
  ifIn('([{', 'srl_open');
  ifIn(')]}', 'srl_close');
  ifIn('"`', 'srl_delim');
  a.ifChar(CH('\''), 'srl_quote');
  a.ifChar(CH('/'), 'srl_slash');
  a.ifChar(0x21d2, 'srl_uarrow');
  a.ifClass(C_OP, 'srl_op');
  a.ifClass(C_WSTART, 'srl_word');
  clearEnds();
  a.label('srl_adv').advance().jmp('srl_loop');
  a.label('srl_open').alui('add', R_DEPTH, 1);
  clearEnds();
  a.jmp('srl_adv');
  a.label('srl_close').alui('sub', R_DEPTH, 1).ifCmpI('ge', R_DEPTH, 0, 'srl_close2');
  a.alui('or', R_LS, LS_CLOSES);
  a.label('srl_close2');
  clearEnds();
  a.jmp('srl_adv');
  a.label('srl_delim');
  clearEnds();
  a.advance().mov(R_A, R_X).const_(R_B, 0).ifCmpI('ne', R_X, CH('"'), 'srl_delim2').const_(R_B, 1);
  a.label('srl_delim2').call('skip_delimited').jmp('srl_loop');
  a.label('srl_quote');
  clearEnds();
  a.advance().call('skip_char_or_quote_tail');
  for (const c of '([{') a.ifCmpI('eq', R_RET, CH(c), 'srl_q_open');
  for (const c of ')]}') a.ifCmpI('eq', R_RET, CH(c), 'srl_q_close');
  a.jmp('srl_loop');
  a.label('srl_q_open').alui('add', R_DEPTH, 1).jmp('srl_loop');
  a.label('srl_q_close').alui('sub', R_DEPTH, 1).jmp('srl_loop');
  a.label('srl_slash').advance().ifChar(CH('/'), 'srl_ret');
  a.ifNChar(CH('*'), 'srl_lone');
  a.advance().const_(R_B, 1).call('cbb').ifCmpI('eq', R_RET, 0, 'srl_ret').jmp('srl_loop');
  a.label('srl_lone');
  clearEnds();
  a.jmp('srl_loop');
  a.label('srl_uarrow').ifCmpI('ne', R_DEPTH, 0, 'srl_ua2').alui('or', R_LS, LS_ARROW);
  a.label('srl_ua2');
  clearEnds();
  a.jmp('srl_adv');
  // R_X is the first character, R_C the second, R_T2 the extra count.
  a.label('srl_op').advance().lookahead(R_C).const_(R_T2, 0);
  a.label('srl_op_loop').ifNClass(C_OP, 'srl_op_done').advance().alui('add', R_T2, 1).jmp('srl_op_loop');
  a.label('srl_op_done').ifCmpI('ne', R_DEPTH, 0, 'srl_op_end').ifCmpI('ne', R_T2, 1, 'srl_op_end');
  a.ifCmpI('ne', R_X, CH('='), 'srl_op_gen').ifCmpI('ne', R_C, CH('>'), 'srl_op_gen');
  a.alui('or', R_LS, LS_ARROW);
  a.label('srl_op_gen').ifCmpI('ne', R_X, CH('<'), 'srl_op_end').ifCmpI('ne', R_C, CH('-'), 'srl_op_end');
  ifLs(LS_ARROW, 'srl_op_end');
  a.alui('or', R_LS, LS_GEN);
  a.label('srl_op_end');
  clearEnds();
  a.jmp('srl_loop');
  a.label('srl_word').call('read_word');
  clearEnds();
  a.ifCmpI('ne', R_DEPTH, 0, 'srl_loop');
  a.ifBufEq(S('then'), 'srl_cond').ifBufEq(S('do'), 'srl_cond').jmp('srl_loop');
  a.label('srl_cond').alui('or', R_LS, LS_ENDS | LS_HASCOND).jmp('srl_loop');
  a.label('srl_ret').ret();

  // op_left_class(first = R_C) -> R_A
  a.label('op_left_class');
  for (const [chars, sym] of [['|', OP_LEFT_OR], ['^', OP_LEFT_XOR], ['&', OP_LEFT_AND],
    ['=!', OP_LEFT_EQ], ['<>', OP_LEFT_REL], [':', OP_LEFT_COLON], ['+-', OP_LEFT_ADD],
    ['*%', OP_LEFT_MUL]]) {
    const next = L('olc');
    a.const_(R_A, sym);
    for (const c of chars) a.ifCmpI('eq', R_C, CH(c), 'olc_ret');
    a.label(next);
  }
  a.const_(R_A, OP_LEFT_OTHER);
  a.label('olc_ret').ret();

  // next_line_column -> R_COL
  a.label('next_line_column');
  a.label('nlc_line').ifEof('nlc_loop').ifChar(CH('\n'), 'nlc_loop').advance().jmp('nlc_line');
  a.label('nlc_loop').ifEof('nlc_eof');
  a.advance().call('adv_blanks').ifNChar(CH('\r'), 'nlc_test').advance();
  a.label('nlc_test').ifChar(CH('\n'), 'nlc_loop').ifEof('nlc_loop');
  a.getColumn(R_COL).ret();
  a.label('nlc_eof').const_(R_COL, -1).ret();

  // consume_digit_group; sets R_T2 on a separator.
  a.label('cdg').const_(R_RET, 0).ifNClass(C_DIGIT, 'cdg_ret').advance();
  a.label('cdg_loop').ifNClass(C_DIGIT, 'cdg_sep').advance().jmp('cdg_loop');
  a.label('cdg_sep').const_(R_RET, 1).ifNChar(CH('_'), 'cdg_ret');
  a.advance().const_(R_RET, 0).ifNClass(C_DIGIT, 'cdg_ret');
  a.const_(R_T2, 1).advance().jmp('cdg_loop');
  a.label('cdg_ret').ret();

  // scan_float_with_separator (a tail: ends in T or F). R_W is is_float.
  a.label('scan_float').const_(R_T2, 0).call('cdg');
  a.ifCmpI('eq', R_RET, 0, 'F').ifCmpI('eq', R_T2, 0, 'F');
  a.const_(R_W, 0);
  a.ifNChar(CH('.'), 'sf_exp').advance().call('cdg').ifCmpI('eq', R_RET, 0, 'F').const_(R_W, 1);
  a.label('sf_exp').ifChar(CH('e'), 'sf_exp2').ifNChar(CH('E'), 'sf_suffix');
  a.label('sf_exp2').advance().ifChar(CH('+'), 'sf_sign').ifNChar(CH('-'), 'sf_exp3');
  a.label('sf_sign').advance();
  a.label('sf_exp3').call('cdg').ifCmpI('eq', R_RET, 0, 'F').const_(R_W, 1);
  a.label('sf_suffix');
  ifIn('dDfF', 'sf_suffix2');
  a.jmp('sf_end');
  a.label('sf_suffix2').advance().const_(R_W, 1);
  a.label('sf_end').ifCmpI('eq', R_W, 0, 'F').markEnd();
  emit(FLOATING_POINT_WITH_SEPARATORS);

  // scan_string_content(lexer, is_multiline = R_A, string_mode = R_B) (a tail)
  a.label('scan_string_content').const_(R_T, 0);
  a.label('ssc_loop').ifNChar(CH('"'), 'ssc_dollar');
  a.advance().alui('add', R_T, 1);
  a.ifCmpI('ne', R_A, 0, 'ssc_ml').markEnd();
  emit(SINGLE_LINE_STRING_END);
  a.label('ssc_ml').ifCmpI('lt', R_T, 3, 'ssc_loop').ifChar(CH('"'), 'ssc_loop');
  a.markEnd();
  emit(MULTILINE_STRING_END);
  a.label('ssc_dollar').ifNChar(CH('$'), 'ssc_other').ifCmpI('eq', R_B, 0, 'ssc_other');
  a.ifCmpI('eq', R_B, 2, 'ssc_raw');
  a.const_(R_SYM, INTERPOLATED_STRING_MIDDLE).ifCmpI('eq', R_A, 0, 'ssc_mark');
  a.const_(R_SYM, INTERPOLATED_MULTILINE_STRING_MIDDLE).jmp('ssc_mark');
  a.label('ssc_raw').const_(R_SYM, RAW_STRING_MIDDLE).ifCmpI('eq', R_A, 0, 'ssc_mark');
  a.const_(R_SYM, RAW_STRING_MULTILINE_MIDDLE);
  a.label('ssc_mark').markEnd().jmp('T');
  a.label('ssc_other').const_(R_T, 0).ifNChar(CH('\\'), 'ssc_nl');
  a.ifCmpI('ne', R_A, 0, 'ssc_skip_esc').ifCmpI('eq', R_B, 2, 'ssc_skip_esc');
  a.const_(R_SYM, SIMPLE_STRING_MIDDLE).ifCmpI('eq', R_B, 0, 'ssc_mark');
  a.const_(R_SYM, INTERPOLATED_STRING_MIDDLE).jmp('ssc_mark');
  a.label('ssc_skip_esc').advance();
  a.ifCmpI('ne', R_A, 0, 'ssc_loop').ifCmpI('ne', R_B, 2, 'ssc_loop');
  a.ifChar(CH('"'), 'ssc_skip2').ifNChar(CH('\\'), 'ssc_loop');
  a.label('ssc_skip2').advance().jmp('ssc_loop');
  a.label('ssc_nl').ifNChar(CH('\n'), 'ssc_eof').ifCmpI('eq', R_A, 0, 'F');
  a.label('ssc_eof').ifEof('F');
  a.advance().jmp('ssc_loop');

  return {
    entry: 0,
    regPersist: (1 << PERSIST) - 1,
    stacks: [{ persist: true }],
    stackInit: [],
    classes: CLASSES,
    maps: [],
    strings: strings.map((w) => Array.from(Buffer.from(w, 'latin1'))),
    validSets: [],
    jumpTable: [],
    code: a.build(),
  };
}

module.exports = { build };
