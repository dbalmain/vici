// The smallest grammar that exercises every table ts_wheel_agree.c compares:
// a word token (so keyword_lex_fn exists), a reserved-word set, large and
// small parse states, a field, an alias and a supertype.
module.exports = grammar({
  name: 'agree',
  word: $ => $.identifier,
  extras: _ => [/\s/],
  supertypes: $ => [$._statement],
  reserved: {
    global: _ => ['let', 'while'],
  },
  rules: {
    program: $ => repeat($._statement),
    _statement: $ => choice($.binding, $.loop, $.call),
    binding: $ => seq('let', field('name', $.identifier), '=', $._value, ';'),
    loop: $ => seq('while', $.identifier, '{', repeat($._statement), '}'),
    call: $ => seq(alias($.identifier, $.callee), '(', optional($._value), ')', ';'),
    _value: $ => choice($.identifier, $.number),
    identifier: _ => /[a-z_]+/,
    number: _ => /\d+/,
  },
});
