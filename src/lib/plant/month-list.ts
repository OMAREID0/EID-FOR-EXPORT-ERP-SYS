/**
 * A list on a screen shows its newest lines, or every line of one month, so a page opens as fast
 * after three years as on the first day. Parameter $n is that month as YYYY-MM, or null.
 */
export const inMonth = (date: string, n = 1) => `($${n}::text is null or to_char(${date}, 'YYYY-MM') = $${n})`;
export const newestOnly = (n = 1, lines = 100) => `limit case when $${n}::text is null then ${lines} end`;

/**
 * The day on the paper of a document, also when it was put right after its month closed: the books
 * hold it on a later day then. Lists show this day, and find the document in its own month.
 */
export const paperDay = (kind: string, row: string) => `plant_day_of('${kind}', ${row}.id, ${row}.doc_date)`;
