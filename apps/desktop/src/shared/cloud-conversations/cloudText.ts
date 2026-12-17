const WHITE_SPACE = /^\p{White_Space}$/u;

/**
 * Trims `text` as the host (Rust `str::trim`) and the server (.NET
 * `string.Trim()`) trim the query: exactly the Unicode White_Space
 * characters, so U+0085 goes and U+FEFF stays (`String.prototype.trim` does
 * the reverse). Every such character is one UTF-16 code unit; the scan is
 * linear (an edge regular expression is quadratic on a long inner run).
 */
export function trimLikeHost(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && WHITE_SPACE.test(text[start]!)) start += 1;
  while (end > start && WHITE_SPACE.test(text[end - 1]!)) end -= 1;
  return text.slice(start, end);
}
