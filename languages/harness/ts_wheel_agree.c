// Compare two compiled TSLanguage values: the tag's parser.c, and the wheel.
//
// A wheel-only release has no parser.c to diff. The wheel's compiled module
// is what speaks, and the only way to read it is the TSLanguage the binding
// returns. This file is compiled against the *tag's* tree_sitter/parser.h
// (the layout the wheel was built with, if the tag is that source) and then
// handed both pointers.
//
// TS_LANG_ABI is the header's layout, not the number stored in the grammar:
//   15  abi_version, TSLexerMode, reserved words, supertypes, name
//   14  version, TSLexMode, primary_state_ids
//   13  version, TSLexMode, no primary_state_ids
//
// Compared: every data table the runtime indexes. Not compared: metadata
// (minor/patch can move without a table change, and the transcoder drops
// it), and function-pointer identity. lex_fn and keyword_lex_fn are code,
// so they are compared by running both on the same tape. The external
// scanner's functions are a different file; matching parser.c is what
// licenses taking that file from the same tag.

#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "tree_sitter/parser.h"

#ifndef TS_LANG_ABI
#error "compile with -DTS_LANG_ABI=13, 14 or 15"
#endif

static int fail(char *err, size_t n, const char *fmt, ...) {
  va_list ap;
  va_start(ap, fmt);
  if (n) vsnprintf(err, n, fmt, ap);
  va_end(ap);
  return 1;
}

static uint32_t abi_of(const TSLanguage *lang) {
#if TS_LANG_ABI >= 15
  return lang->abi_version;
#else
  return lang->version;
#endif
}

static void lex_parts(const TSLanguage *lang, uint32_t state,
                      uint16_t *lex, uint16_t *ext, uint16_t *reserved) {
  *lex = lang->lex_modes[state].lex_state;
  *ext = lang->lex_modes[state].external_lex_state;
#if TS_LANG_ABI >= 15
  *reserved = lang->lex_modes[state].reserved_word_set_id;
#else
  (void)lang;
  *reserved = 0;
#endif
}

static int cmp_u16(const char *what, const uint16_t *a, const uint16_t *b,
                   size_t count, char *err, size_t n) {
  for (size_t i = 0; i < count; i++) {
    if (a[i] != b[i]) return fail(err, n, "%s[%zu]: %u != %u", what, i, a[i], b[i]);
  }
  return 0;
}

static int cmp_cstr(const char *what, size_t i, const char *a, const char *b,
                    char *err, size_t n) {
  if (a == NULL || b == NULL) {
    if (a == b) return 0;
    return fail(err, n, "%s[%zu] is null on one side", what, i);
  }
  if (strcmp(a, b) != 0) return fail(err, n, "%s[%zu]: %s != %s", what, i, a, b);
  return 0;
}

static int small_words(const uint16_t *data, uint32_t available, uint32_t *out,
                       char *err, size_t n) {
  if (available < 1) return fail(err, n, "small parse state is empty");
  uint32_t groups = data[0];
  uint32_t i = 1;
  if (groups > available) return fail(err, n, "small parse state has %u groups", groups);
  for (uint32_t g = 0; g < groups; g++) {
    if (i + 2 > available) return fail(err, n, "small parse state truncated");
    uint32_t nsym = data[i + 1];
    if (i + 2 + nsym > available) return fail(err, n, "small parse state truncated");
    i += 2 + nsym;
  }
  *out = i;
  return 0;
}

// Section values of terminal groups are action-table indexes. Zero means
// "no action" (ts_language_has_actions), so it is not an index.
static int note_actions(const TSLanguage *lang, unsigned char *seen) {
  uint32_t symbols = lang->symbol_count;
  uint32_t tokens = lang->token_count;
  for (uint32_t state = 0; state < lang->large_state_count; state++) {
    const uint16_t *row = lang->parse_table + (size_t)state * symbols;
    for (uint32_t sym = 0; sym < tokens && sym < symbols; sym++) {
      if (row[sym] != 0) seen[row[sym]] = 1;
    }
  }
  uint32_t nsmall = lang->state_count - lang->large_state_count;
  for (uint32_t s = 0; s < nsmall; s++) {
    uint32_t start = lang->small_parse_table_map[s];
    uint32_t available = 1u << 20;
    if (s + 1 < nsmall) {
      uint32_t next = lang->small_parse_table_map[s + 1];
      if (next < start) return 1;
      available = next - start;
    }
    // Unreachable today: small_words has already refused an empty state.
    if (available < 1) return 1;
    const uint16_t *data = lang->small_parse_table + start;
    uint32_t groups = data[0];
    uint32_t i = 1;
    for (uint32_t g = 0; g < groups; g++) {
      if (i + 2 > available) return 1;
      uint16_t section = data[i];
      uint32_t nsym = data[i + 1];
      if (i + 2 + nsym > available) return 1;
      int terminal = 0, nonterminal = 0;
      for (uint32_t k = 0; k < nsym; k++) {
        if (data[i + 2 + k] < tokens) terminal = 1;
        else nonterminal = 1;
      }
      if (terminal && section != 0) seen[section] = 1;
      (void)nonterminal;
      i += 2 + nsym;
    }
  }
  return 0;
}

static int cmp_action(const TSParseAction *a, const TSParseAction *b,
                      const char *where, char *err, size_t n) {
  if (a->shift.type != b->shift.type) {
    return fail(err, n, "%s type %u != %u", where, a->shift.type, b->shift.type);
  }
  switch (a->shift.type) {
    case TSParseActionTypeShift:
      if (a->shift.state != b->shift.state || a->shift.extra != b->shift.extra ||
          a->shift.repetition != b->shift.repetition) {
        return fail(err, n, "%s shift differs", where);
      }
      return 0;
    case TSParseActionTypeReduce:
      if (a->reduce.child_count != b->reduce.child_count ||
          a->reduce.symbol != b->reduce.symbol ||
          a->reduce.dynamic_precedence != b->reduce.dynamic_precedence ||
          a->reduce.production_id != b->reduce.production_id) {
        return fail(err, n, "%s reduce differs", where);
      }
      return 0;
    case TSParseActionTypeAccept:
    case TSParseActionTypeRecover:
      return 0;
    default:
      return fail(err, n, "%s unknown action type %u", where, a->shift.type);
  }
}

static int cmp_actions(const TSLanguage *a, const TSLanguage *b, char *err, size_t n) {
  unsigned char *seen = calloc(65536, 1);
  if (!seen) return fail(err, n, "out of memory");
  if (note_actions(a, seen) || note_actions(b, seen)) {
    free(seen);
    return fail(err, n, "small parse table is not walkable");
  }
  for (int index = 0; index < 65536; index++) {
    if (!seen[index]) continue;
    const TSParseActionEntry *ea = &a->parse_actions[index];
    const TSParseActionEntry *eb = &b->parse_actions[index];
    if (ea->entry.count != eb->entry.count || ea->entry.reusable != eb->entry.reusable) {
      free(seen);
      return fail(err, n, "parse action %d header differs", index);
    }
    for (unsigned j = 0; j < ea->entry.count; j++) {
      char where[64];
      snprintf(where, sizeof where, "parse action %d.%u", index, j);
      if (cmp_action(&ea[1 + j].action, &eb[1 + j].action, where, err, n)) {
        free(seen);
        return 1;
      }
    }
  }
  free(seen);
  return 0;
}

static int cmp_alias_map(const TSLanguage *a, const TSLanguage *b, char *err, size_t n) {
  if (a->alias_map == NULL || b->alias_map == NULL) {
    if (a->alias_map == b->alias_map) return 0;
    return fail(err, n, "alias_map is null on one side");
  }
  uint32_t i = 0;
  for (;;) {
    if (i > 1000000) return fail(err, n, "alias_map is not terminated");
    uint16_t sym_a = a->alias_map[i];
    uint16_t sym_b = b->alias_map[i];
    if (sym_a != sym_b) return fail(err, n, "alias_map[%u]: %u != %u", i, sym_a, sym_b);
    if (sym_a == 0) return 0;
    uint16_t count_a = a->alias_map[i + 1];
    uint16_t count_b = b->alias_map[i + 1];
    if (count_a != count_b) return fail(err, n, "alias_map[%u] count differs", i);
    if (cmp_u16("alias_map", a->alias_map + i + 2, b->alias_map + i + 2, count_a, err, n)) {
      return 1;
    }
    i += 2u + count_a;
  }
}

static int cmp_strings(const char *what, const char *const *a, const char *const *b,
                       size_t count, char *err, size_t n) {
  if (count == 0) return 0;
  if (a == NULL || b == NULL) {
    if (a == b) return 0;
    return fail(err, n, "%s is null on one side", what);
  }
  for (size_t i = 0; i < count; i++) {
    if (cmp_cstr(what, i, a[i], b[i], err, n)) return 1;
  }
  return 0;
}

int ts_languages_data_agree(const void *left, const void *right, char *err, size_t err_n) {
  const TSLanguage *a = left;
  const TSLanguage *b = right;
  if (a == NULL || b == NULL) return fail(err, err_n, "null language");
  if (abi_of(a) != abi_of(b)) {
    return fail(err, err_n, "abi %u != %u", abi_of(a), abi_of(b));
  }

  uint32_t fields[] = {
      a->symbol_count,           b->symbol_count,        a->alias_count,
      b->alias_count,            a->token_count,         b->token_count,
      a->external_token_count,   b->external_token_count, a->state_count,
      b->state_count,            a->large_state_count,   b->large_state_count,
      a->production_id_count,    b->production_id_count, a->field_count,
      b->field_count,
  };
  const char *names[] = {
      "symbol_count", "alias_count", "token_count", "external_token_count",
      "state_count",  "large_state_count", "production_id_count", "field_count",
  };
  for (int i = 0; i < 8; i++) {
    if (fields[i * 2] != fields[i * 2 + 1]) {
      return fail(err, err_n, "%s %u != %u", names[i], fields[i * 2], fields[i * 2 + 1]);
    }
  }
  if (a->max_alias_sequence_length != b->max_alias_sequence_length) {
    return fail(err, err_n, "max_alias_sequence_length differs");
  }
  if (a->keyword_capture_token != b->keyword_capture_token) {
    return fail(err, err_n, "keyword_capture_token %u != %u",
                a->keyword_capture_token, b->keyword_capture_token);
  }
  if (a->large_state_count > a->state_count) {
    return fail(err, err_n, "large_state_count exceeds state_count");
  }

  size_t symbols = (size_t)a->symbol_count + a->alias_count;
  if (cmp_strings("symbol_names", a->symbol_names, b->symbol_names, symbols, err, err_n)) {
    return 1;
  }
  if (a->symbol_metadata == NULL || b->symbol_metadata == NULL) {
    return fail(err, err_n, "symbol_metadata is null");
  }
  for (size_t i = 0; i < symbols; i++) {
    TSSymbolMetadata ma = a->symbol_metadata[i];
    TSSymbolMetadata mb = b->symbol_metadata[i];
    if (ma.visible != mb.visible || ma.named != mb.named || ma.supertype != mb.supertype) {
      return fail(err, err_n, "symbol_metadata[%zu] differs", i);
    }
  }
  if (cmp_u16("public_symbol_map", a->public_symbol_map, b->public_symbol_map, symbols, err, err_n)) {
    return 1;
  }

  if (a->field_count > 0) {
    if (cmp_strings("field_names", a->field_names, b->field_names,
                    (size_t)a->field_count + 1, err, err_n)) {
      return 1;
    }
    uint32_t need = 0;
    for (uint32_t pid = 0; pid < a->production_id_count; pid++) {
      if (a->field_map_slices[pid].index != b->field_map_slices[pid].index ||
          a->field_map_slices[pid].length != b->field_map_slices[pid].length) {
        return fail(err, err_n, "field_map_slices[%u] differs", pid);
      }
      uint32_t end = (uint32_t)a->field_map_slices[pid].index + a->field_map_slices[pid].length;
      if (end > need) need = end;
    }
    for (uint32_t i = 0; i < need; i++) {
      if (a->field_map_entries[i].field_id != b->field_map_entries[i].field_id ||
          a->field_map_entries[i].child_index != b->field_map_entries[i].child_index ||
          a->field_map_entries[i].inherited != b->field_map_entries[i].inherited) {
        return fail(err, err_n, "field_map_entries[%u] differs", i);
      }
    }
  }

  if (a->max_alias_sequence_length > 0 && a->production_id_count > 0) {
    size_t count = (size_t)a->production_id_count * a->max_alias_sequence_length;
    if (cmp_u16("alias_sequences", a->alias_sequences, b->alias_sequences, count, err, err_n)) {
      return 1;
    }
  }
  if (cmp_alias_map(a, b, err, err_n)) return 1;

  if (a->large_state_count > 0 && a->symbol_count > 0) {
    size_t count = (size_t)a->large_state_count * a->symbol_count;
    if (cmp_u16("parse_table", a->parse_table, b->parse_table, count, err, err_n)) return 1;
  }

  uint32_t nsmall = a->state_count - a->large_state_count;
  if (nsmall > 0) {
    for (uint32_t s = 0; s < nsmall; s++) {
      if (a->small_parse_table_map[s] != b->small_parse_table_map[s]) {
        return fail(err, err_n, "small_parse_table_map[%u] differs", s);
      }
    }
    for (uint32_t s = 0; s < nsmall; s++) {
      uint32_t start = a->small_parse_table_map[s];
      uint32_t available = 1u << 20;
      int last = s + 1 == nsmall;
      if (!last) {
        uint32_t next = a->small_parse_table_map[s + 1];
        if (next < start) return fail(err, err_n, "small_parse_table_map goes backwards");
        available = next - start;
      }
      uint32_t words = 0;
      if (small_words(a->small_parse_table + start, available, &words, err, err_n)) return 1;
      uint32_t words_b = 0;
      if (small_words(b->small_parse_table + start, available, &words_b, err, err_n)) return 1;
      if (words != words_b) return fail(err, err_n, "small state %u length differs", s);
      uint32_t compare = last ? words : available;
      if (cmp_u16("small_parse_table", a->small_parse_table + start,
                  b->small_parse_table + start, compare, err, err_n)) {
        return 1;
      }
    }
  }
  if (cmp_actions(a, b, err, err_n)) return 1;

  uint16_t max_ext = 0;
  uint16_t max_lex = 0;
  uint16_t max_reserved = 0;
  for (uint32_t i = 0; i < a->state_count; i++) {
    uint16_t lex_a, ext_a, res_a, lex_b, ext_b, res_b;
    lex_parts(a, i, &lex_a, &ext_a, &res_a);
    lex_parts(b, i, &lex_b, &ext_b, &res_b);
    if (lex_a != lex_b || ext_a != ext_b || res_a != res_b) {
      return fail(err, err_n, "lex_modes[%u] differs", i);
    }
    if (lex_a > max_lex) max_lex = lex_a;
    if (ext_a > max_ext) max_ext = ext_a;
    if (res_a > max_reserved) max_reserved = res_a;
  }
  (void)max_lex;

  if (a->external_token_count > 0) {
    if (cmp_u16("external_scanner.symbol_map", a->external_scanner.symbol_map,
                b->external_scanner.symbol_map, a->external_token_count, err, err_n)) {
      return 1;
    }
    uint32_t rows = (uint32_t)max_ext + 1;
    uint32_t width = a->external_token_count;
    if (a->external_scanner.states == NULL || b->external_scanner.states == NULL) {
      return fail(err, err_n, "external_scanner.states is null");
    }
    for (uint32_t r = 0; r < rows; r++) {
      for (uint32_t c = 0; c < width; c++) {
        int ba = a->external_scanner.states[r * width + c] ? 1 : 0;
        int bb = b->external_scanner.states[r * width + c] ? 1 : 0;
        if (ba != bb) return fail(err, err_n, "external_scanner.states[%u][%u] differs", r, c);
      }
    }
  }

#if TS_LANG_ABI >= 14
  if (a->state_count > 0) {
    if (cmp_u16("primary_state_ids", a->primary_state_ids, b->primary_state_ids,
                a->state_count, err, err_n)) {
      return 1;
    }
  }
#endif

#if TS_LANG_ABI >= 15
  if (cmp_cstr("name", 0, a->name, b->name, err, err_n)) return 1;
  if (a->max_reserved_word_set_size != b->max_reserved_word_set_size) {
    return fail(err, err_n, "max_reserved_word_set_size differs");
  }
  if (a->max_reserved_word_set_size > 0) {
    size_t count = (size_t)(max_reserved + 1) * a->max_reserved_word_set_size;
    if (cmp_u16("reserved_words", a->reserved_words, b->reserved_words, count, err, err_n)) {
      return 1;
    }
  }
  if (a->supertype_count != b->supertype_count) {
    return fail(err, err_n, "supertype_count differs");
  }
  if (a->supertype_count > 0) {
    if (cmp_u16("supertype_symbols", a->supertype_symbols, b->supertype_symbols,
                a->supertype_count, err, err_n)) {
      return 1;
    }
    for (uint32_t i = 0; i < a->supertype_count; i++) {
      TSSymbol sym = a->supertype_symbols[i];
      if (a->supertype_map_slices[sym].index != b->supertype_map_slices[sym].index ||
          a->supertype_map_slices[sym].length != b->supertype_map_slices[sym].length) {
        return fail(err, err_n, "supertype_map_slices[%u] differs", sym);
      }
      uint32_t index = a->supertype_map_slices[sym].index;
      uint32_t length = a->supertype_map_slices[sym].length;
      if (cmp_u16("supertype_map_entries", a->supertype_map_entries + index,
                  b->supertype_map_entries + index, length, err, err_n)) {
        return 1;
      }
    }
  }
#endif
  return 0;
}

// --- lexer tape -------------------------------------------------------------
//
// The generated lexer is machine code. Both sides see one host, so a trace
// difference is the grammar, not the compiler and not libc ctype (the
// generated lexer matches ranges, it does not call isw*).

typedef struct {
  TSLexer lexer;
  const uint8_t *begin;
  const uint8_t *p;
  const uint8_t *end;
  const uint8_t *marked;
  uint32_t steps;
  uint32_t cap;
  uint64_t hash;
  int spun;
} Mock;

static Mock *mock_of(TSLexer *lexer) { return (Mock *)lexer; }

static void mix(Mock *m, uint64_t x) {
  m->hash ^= x;
  m->hash *= 0x100000001b3ULL;
}

static uint32_t utf8_width(const uint8_t *p, const uint8_t *end) {
  if (p >= end) return 0;
  uint8_t c = *p;
  if (c < 0x80) return 1;
  if ((c & 0xe0) == 0xc0 && p + 1 < end && (p[1] & 0xc0) == 0x80) return 2;
  if ((c & 0xf0) == 0xe0 && p + 2 < end && (p[1] & 0xc0) == 0x80 && (p[2] & 0xc0) == 0x80) {
    return 3;
  }
  if ((c & 0xf8) == 0xf0 && p + 3 < end && (p[1] & 0xc0) == 0x80 && (p[2] & 0xc0) == 0x80 &&
      (p[3] & 0xc0) == 0x80) {
    return 4;
  }
  return 1;
}

static int32_t codepoint(const uint8_t *p, uint32_t n) {
  if (n <= 1) return n ? p[0] : 0;
  if (n == 2) return ((p[0] & 0x1f) << 6) | (p[1] & 0x3f);
  if (n == 3) return ((p[0] & 0x0f) << 12) | ((p[1] & 0x3f) << 6) | (p[2] & 0x3f);
  return ((p[0] & 0x07) << 18) | ((p[1] & 0x3f) << 12) | ((p[2] & 0x3f) << 6) | (p[3] & 0x3f);
}

static void load_lookahead(Mock *m) {
  m->lexer.lookahead = codepoint(m->p, utf8_width(m->p, m->end));
}

static void mock_advance(TSLexer *lexer, bool skip) {
  Mock *m = mock_of(lexer);
  if (m->steps++ > m->cap) {
    m->spun = 1;
    return;
  }
  mix(m, skip ? 1 : 2);
  mix(m, (uint64_t)(m->p - m->begin));
  uint32_t n = utf8_width(m->p, m->end);
  if (n) m->p += n;
  load_lookahead(m);
}

static void mock_mark(TSLexer *lexer) {
  Mock *m = mock_of(lexer);
  m->marked = m->p;
  mix(m, 3);
  mix(m, (uint64_t)(m->p - m->begin));
}

static uint32_t mock_column(TSLexer *lexer) {
  Mock *m = mock_of(lexer);
  const uint8_t *p = m->p;
  while (p > m->begin && p[-1] != '\n') p--;
  uint32_t col = 0;
  while (p < m->p) {
    uint32_t n = utf8_width(p, m->p);
    if (!n) break;
    p += n;
    col++;
  }
  mix(m, 4);
  mix(m, col);
  return col;
}

static bool mock_range(const TSLexer *lexer) {
  const Mock *m = (const Mock *)lexer;
  return m->p == m->begin;
}

static bool mock_eof(const TSLexer *lexer) {
  const Mock *m = (const Mock *)lexer;
  return m->p >= m->end;
}

static void mock_log(const TSLexer *lexer, const char *fmt, ...) {
  (void)lexer;
  (void)fmt;
}

typedef struct {
  int accepted;
  uint16_t symbol;
  uint32_t marked;
  uint32_t consumed;
  uint64_t hash;
  int spun;
} LexOut;

static void run_lex(bool (*fn)(TSLexer *, TSStateId), uint16_t state,
                    const uint8_t *text, uint32_t length, uint32_t offset, LexOut *out) {
  Mock m;
  memset(&m, 0, sizeof m);
  m.lexer.advance = mock_advance;
  m.lexer.mark_end = mock_mark;
  m.lexer.get_column = mock_column;
  m.lexer.is_at_included_range_start = mock_range;
  m.lexer.eof = mock_eof;
  m.lexer.log = mock_log;
  m.begin = text;
  m.end = text + length;
  m.p = text + offset;
  m.marked = m.p;
  m.cap = (length - offset) + 16;
  m.hash = 0xcbf29ce484222325ULL;
  load_lookahead(&m);
  bool ok = fn(&m.lexer, state);
  out->spun = m.spun;
  out->accepted = ok ? 1 : 0;
  out->symbol = ok ? m.lexer.result_symbol : 0;
  out->marked = (uint32_t)(m.marked - text);
  out->consumed = (uint32_t)(m.p - text);
  mix(&m, ok ? 5 : 6);
  if (ok) mix(&m, m.lexer.result_symbol);
  mix(&m, out->marked);
  mix(&m, out->consumed);
  out->hash = m.hash;
}

// The highest lex state a parse state enters. A state that never lexes (a
// non-terminal extra's, since tree-sitter 0.25) holds (TSStateId)-1, which is
// no state of lex_fn's: counting it would run 65,536 states over every tape.
static int lex_max_state(const TSLanguage *lang) {
  int max_state = 0;
  for (uint32_t i = 0; i < lang->state_count; i++) {
    int state = lang->lex_modes[i].lex_state;
    if (state == (TSStateId)-1) continue;
    if (state > max_state) max_state = state;
  }
  return max_state;
}

static int tape_agrees(bool (*fa)(TSLexer *, TSStateId), bool (*fb)(TSLexer *, TSStateId),
                       int max_state, const uint8_t *text, uint32_t length, const char *label,
                       const char *which, char *err, size_t n) {
  for (int state = 0; state <= max_state; state++) {
    for (uint32_t offset = 0; offset <= length; offset++) {
      LexOut oa, ob;
      run_lex(fa, (uint16_t)state, text, length, offset, &oa);
      run_lex(fb, (uint16_t)state, text, length, offset, &ob);
      int same = oa.accepted == ob.accepted && oa.symbol == ob.symbol && oa.marked == ob.marked &&
                 oa.consumed == ob.consumed && oa.hash == ob.hash && oa.spun == ob.spun;
      if (same) continue;
      return fail(err, n,
                  "%s %s state %d offset %u: tag accepted=%d symbol=%u mark=%u consumed=%u spun=%d; "
                  "wheel accepted=%d symbol=%u mark=%u consumed=%u spun=%d",
                  which, label, state, offset, oa.accepted, oa.symbol, oa.marked, oa.consumed, oa.spun,
                  ob.accepted, ob.symbol, ob.marked, ob.consumed, ob.spun);
    }
  }
  return 0;
}

static int one_tape(const TSLanguage *a, const TSLanguage *b, const uint8_t *text,
                    uint32_t length, const char *label, char *err, size_t n) {
  int max_state = lex_max_state(a);
  if (a->lex_fn == NULL || b->lex_fn == NULL) return fail(err, n, "lex_fn is null");
  if (tape_agrees(a->lex_fn, b->lex_fn, max_state, text, length, label, "lex", err, n)) return 1;
  if ((a->keyword_lex_fn == NULL) != (b->keyword_lex_fn == NULL)) {
    return fail(err, n, "keyword_lex_fn is null on one side");
  }
  if (a->keyword_lex_fn != NULL) {
    // tree-sitter enters keyword_lex_fn only at state 0 (ts_parser__call_keyword_lex_fn).
    if (tape_agrees(a->keyword_lex_fn, b->keyword_lex_fn, 0, text, length, label, "keyword",
                    err, n)) {
      return 1;
    }
  }
  return 0;
}

int ts_languages_lex_agree(const void *left, const void *right, const uint8_t *text,
                           uint32_t length, const char *label, char *err, size_t err_n) {
  const TSLanguage *a = left;
  const TSLanguage *b = right;
  if (text != NULL) return one_tape(a, b, text, length, label ? label : "input", err, err_n);

  uint8_t byte = 0;
  for (int i = 0; i < 256; i++) {
    byte = (uint8_t)i;
    char name[16];
    snprintf(name, sizeof name, "byte %d", i);
    if (one_tape(a, b, &byte, 1, name, err, err_n)) return 1;
  }
  static const char *probes[] = {
      "",
      "<?php\n",
      "<<<EOF\nhello\nEOF;\n",
      "<<<'EOD'\nnow\nEOD;\n",
      "\"encapsed $var text\"",
      "`execution $var`",
      "/* comment */\nfunction f(){return 1;}\n",
      "a\nb\r\nc",
      "\xc3\xa9\xe6\xbc\xa2",
  };
  for (unsigned i = 0; i < sizeof probes / sizeof probes[0]; i++) {
    if (one_tape(a, b, (const uint8_t *)probes[i], (uint32_t)strlen(probes[i]), "probe", err,
                 err_n)) {
      return 1;
    }
  }
  static const uint8_t nul_probe[] = {0, '\n', 0, '"'};
  if (one_tape(a, b, nul_probe, sizeof nul_probe, "nul probe", err, err_n)) return 1;

  // Every anonymous token's own spelling, so each keyword and operator is lexed
  // whole even when no corpus file uses it. The names already matched in
  // ts_languages_data_agree, so a lexer that spells one differently shows here.
  for (uint32_t sym = 1; sym < a->token_count; sym++) {
    if (a->symbol_metadata[sym].named || a->symbol_names[sym] == NULL) continue;
    const char *word = a->symbol_names[sym];
    char name[48];
    snprintf(name, sizeof name, "token %u", sym);
    if (one_tape(a, b, (const uint8_t *)word, (uint32_t)strlen(word), name, err, err_n)) {
      return 1;
    }
  }
  return 0;
}
