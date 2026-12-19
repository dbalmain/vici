// tree-sitter-powershell 0.26.4's scanner, hand-compiled to scanner-VM
// bytecode. Upstream source is reproduced in comments so the two can be
// diffed by eye; that is the only review this port gets.
//
// One external token and no payload. create() returns NULL, serialize()
// returns 0, and deserialize() is empty, so regPersist is 0 and there are
// no stacks. The token is zero-width: mark_end runs before the loop, and
// every advance is a skip, so the terminator character is left for the
// next token.
//
// iswspace is glibc's UTF-8 answer from harness/ctype/wctype.utf8.json.
// Newline is in that class and is tested first, so it terminates instead
// of being skipped. `lookahead == 0` is a literal NUL, not eof().
'use strict';
const fs = require('fs');
const path = require('path');
const { Asm } = require('../../spike/scanner-vm/asm.js');

const CTYPE = path.join(__dirname, '..', 'ctype', 'wctype.utf8.json');

// Upstream's `enum TOKEN_TYPE`. The grammar names it `_statement_terminator`.
const STATEMENT_TERMINATOR = 0;

const C_SPACE = 0; // iswspace

function build() {
  const ctype = JSON.parse(fs.readFileSync(CTYPE, 'utf8')).classes;
  const a = new Asm();

  // bool tree_sitter_powershell_external_scanner_scan(...) {
  //   return scan_statement_terminator(payload, lexer, valid_symbols);
  // }
  //
  // static bool scan_statement_terminator(...) {
  //   if (valid_symbols[STATEMENT_TERMINATOR]) {
  a.label('entry');
  a.ifNValid(STATEMENT_TERMINATOR, 'fail');

  //     lexer->result_symbol = STATEMENT_TERMINATOR;
  //     // This token has no characters -- everything is lookahead to determine its existence
  //     lexer->mark_end(lexer);
  // result_symbol is what emit reports as it halts. mark_end is now, before
  // any skip, which is what keeps the token empty.
  a.markEnd();

  //     for (;;) {
  a.label('loop');
  //       if (lexer->lookahead == 0) return true;
  //       if (lexer->lookahead == '}') return true;
  //       if (lexer->lookahead == ';') return true;
  //       if (lexer->lookahead == ')') return true;
  //       if (lexer->lookahead == '\n') return true;
  a.ifChar(0, 'emit');
  a.ifChar(0x7d, 'emit');
  a.ifChar(0x3b, 'emit');
  a.ifChar(0x29, 'emit');
  a.ifChar(0x0a, 'emit');
  //       if (!iswspace(lexer->lookahead)) return false;
  //       skip(lexer);   /* lexer->advance(lexer, true) */
  a.ifNClass(C_SPACE, 'fail');
  a.skip();
  a.jmp('loop');
  //     }
  //   }
  //   return false;
  a.label('fail');
  a.fail();

  //       return true;
  a.label('emit');
  a.emit(STATEMENT_TERMINATOR);

  // serialize() returns 0 and deserialize() is empty: regPersist 0, no stacks.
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
