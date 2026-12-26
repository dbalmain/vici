// The `:s` line: reading it, and building what a match is replaced with.
//
// The host keeps the prompt and its own commands. This is only the substitute
// command: `[range]s/pattern/replacement/[flags]`.

/** Why a `:s` cannot run. The message is for the user. */
export class ExError extends Error {}

/**
 * A row named in a range: a one-based number as typed, or `.`, `$`, `'<`, `'>`.
 * @typedef {number | '.' | '$' | "'<" | "'>"} Address
 */
/**
 * @typedef {{ first: Address, last: Address, pattern: string, replacement: string,
 *   every: boolean, ignoreCase: boolean | null }} Substitute
 */

const ADDRESS = String.raw`[.$]|'[<>]|[0-9]+`;
// Only blanks may surround a command, since `\s` and Rust's white space differ.
const COMMAND = new RegExp(String.raw`^[ \t]*(?:(%)|(${ADDRESS})(?:,(${ADDRESS}))?)?[ \t]*s([/#])`, 'u');

/** @param {string} text @returns {Address} */
const address = (text) => (/^[0-9]/.test(text) ? Number(text) : /** @type {Address} */ (text));

/**
 * Read `line`, which is what follows the `:`. Null when it is not a substitute
 * command, so the host can try its own.
 * @param {string} line
 * @returns {Substitute | null}
 */
export function parseSubstitute(line) {
  const head = COMMAND.exec(line);
  if (head === null) return null;
  const [all, whole, first = '.', last = first, delimiter] = head;
  const [pattern, afterPattern] = field(line.slice(all.length), delimiter);
  const [replacement, flags] = field(afterPattern, delimiter);
  /** @type {Substitute} */
  const command = {
    first: whole ? 1 : address(first),
    last: whole ? '$' : address(last),
    // `\/` is only how the delimiter is written here, not an escape the
    // pattern should see.
    pattern: pattern.replace(/\\(.)/gsu, (pair, ch) => (ch === delimiter ? ch : pair)),
    replacement,
    every: false,
    ignoreCase: null,
  };
  for (const flag of flags.replace(/^[ \t]+|[ \t]+$/gu, '')) {
    if (flag === 'g') command.every = true;
    else if (flag === 'i') command.ignoreCase = true;
    else if (flag === 'I') command.ignoreCase = false;
    else throw new ExError(`unsupported flag: ${flag}`);
  }
  return command;
}

/**
 * Everything up to the next delimiter no backslash precedes, and what follows
 * it.
 * @param {string} text
 * @param {string} delimiter
 * @returns {[string, string]}
 */
function field(text, delimiter) {
  for (let at = 0; at < text.length; at += 1) {
    if (text[at] === '\\') at += 1;
    else if (text[at] === delimiter) return [text.slice(0, at), text.slice(at + 1)];
  }
  return [text, ''];
}

/**
 * Read a replacement, checking the groups it names against the pattern, and
 * return what builds the text for a match.
 *
 * `$1` and `\1` are groups, `$0` the whole match, `${12}` and `${name}` the
 * ones that need braces. An unbraced number is one digit, so `$1x` is group 1
 * and an `x`. `$$` is a dollar, and so is a `$` before anything else. `\n` and
 * `\r` start a row, `\t` is a tab, and a backslash before punctuation or a
 * space is that character.
 * @param {string} text
 * @param {RegExp} regex
 * @returns {(match: RegExpMatchArray) => string}
 */
export function template(text, regex) {
  // With an empty alternative the pattern matches anything, and the match
  // lists every group there is.
  const all = /** @type {RegExpExecArray} */ (new RegExp(`${regex.source}|`, 'u').exec(''));
  /** @type {(string | { index: number } | { name: string })[]} */
  const parts = [];
  for (const [part, digit, brace, name, escaped] of text.matchAll(
    /[$\\]([0-9])|(\$\{)(?:([^}]*)\})?|\\([^]?)|\$\$|[^]/gu,
  )) {
    const group = digit ?? name;
    if (group !== undefined) {
      if (/^[0-9]+$/.test(group)) {
        if (Number(group) >= all.length) throw new ExError(`no such group: ${group}`);
        parts.push({ index: Number(group) });
      } else {
        if (!Object.hasOwn(all.groups ?? {}, group)) throw new ExError(`no such group: ${group}`);
        parts.push({ name: group });
      }
    } else if (brace !== undefined) {
      throw new ExError('missing } in the replacement');
    } else if (escaped === '') {
      throw new ExError('the replacement ends in a backslash');
    } else if (escaped !== undefined) {
      if (escaped === 'n' || escaped === 'r') parts.push('\n');
      else if (escaped === 't') parts.push('\t');
      else if (/[a-z]/i.test(escaped)) throw new ExError(`unsupported in a replacement: \\${escaped}`);
      else parts.push(escaped);
    } else {
      parts.push(part === '$$' ? '$' : part);
    }
  }
  // A group that took no part in the match adds nothing.
  return (match) =>
    parts
      .map((part) => {
        if (typeof part === 'string') return part;
        return ('index' in part ? match[part.index] : match.groups?.[part.name]) ?? '';
      })
      .join('');
}
