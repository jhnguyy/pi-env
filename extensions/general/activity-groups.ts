export type ActivityKind = "boundary" | "user" | "answer" | "interrupted" | "work";

/** Keep unknown rows in place. An answer authorizes folding work, not moving it across notices. */
export function projectActivity<T, R>(
  rows: readonly T[],
  kind: (row: T) => ActivityKind,
  fold: (work: readonly T[]) => readonly R[],
  show: (row: T) => R,
): R[] {
  const kinds = rows.map(kind);
  const eligible = new Set<number>();
  let answered = false;
  for (let i = rows.length - 1; i >= 0; i--) {
    switch (kinds[i]) {
      case "answer":
        answered = true;
        break;
      case "user":
      case "interrupted":
        answered = false;
        break;
      case "work":
        if (answered) eligible.add(i);
        break;
    }
  }
  const result: R[] = [];
  for (let i = 0; i < rows.length;) {
    if (!eligible.has(i)) {
      result.push(show(rows[i++]));
      continue;
    }
    const start = i++;
    while (eligible.has(i)) i++;
    result.push(...fold(rows.slice(start, i)));
  }
  return result;
}
