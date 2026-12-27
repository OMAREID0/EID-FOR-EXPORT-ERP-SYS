/** How PGLite hands over dates and big numbers. The tests use it too, so they see what the program sees. */
const text = (v: string) => v;

export const PGLITE_PARSERS = {
  /** int8, such as count(*) */
  20: Number,
  /** date, as YYYY-MM-DD */
  1082: text,
  /** interval */
  1186: text,
};
