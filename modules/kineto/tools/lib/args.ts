/** `--key value`, `--flag`, and positionals. */
export function parseArgs(argv: string[]) {
  const flags: Record<string, string | true> = {};
  const pos: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=', 2);
      if (v !== undefined) flags[k] = v;
      else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) flags[k] = argv[++i];
      else flags[k] = true;
    } else pos.push(a);
  }
  const str = (k: string, d?: string) => (typeof flags[k] === 'string' ? (flags[k] as string) : d);
  const num = (k: string, d: number) => (typeof flags[k] === 'string' ? Number(flags[k]) : d);
  const has = (k: string) => flags[k] !== undefined;
  return { flags, pos, str, num, has };
}
export type Args = ReturnType<typeof parseArgs>;
