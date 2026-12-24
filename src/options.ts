// The check of the option names of a command line. A wrong name must not pass in silence: the sandbox
// would start with a default value in place of the one that the person typed.

/** The number of changes of one character that make `b` from `a`. Two characters in the wrong order are one change. */
function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** The error text for an option that is not in `known`, with the nearest name when one is near. Names have no "--". */
export function notAnOption(given: string, known: readonly string[]): string {
  const name = given.replace(/^-+/, "");
  const [near] = known.map((k) => ({ k, n: distance(name, k) })).sort((a, b) => a.n - b.n);
  return `${given} is not an option.${near && near.n <= Math.max(1, Math.floor(near.k.length / 4)) ? ` Did you mean --${near.k}?` : ""} See --help.`;
}
