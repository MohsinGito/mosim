#!/usr/bin/env bun
/** Klin live ops: telemetry and safe save edits for the game in klin.json (`liveops` adapter). See SKILL.md. */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { cfg } from '../../server/project';
import { diff, setPath } from './save';

type PlayerDoc = { rev: number } & Record<string, any>;
type Adapter = {
  slug: string; label?: string;
  aws: { account: string; region: string; table: (stage: string, name: 'player-state' | 'game-entitlements') => string };
  clickhouse: { cli: string; shared: string; cwd: string };
  queries: string;
  saveKey: (id: string) => string; savePrefix: string;
  upgrade: (d: PlayerDoc) => PlayerDoc;
  summary: (d: PlayerDoc, now: number) => Record<string, unknown>;
  losses: (a: PlayerDoc, b: PlayerDoc) => string[];
  unlock?: (d: PlayerDoc) => void; unlockHelp?: string;
  stats?: (docs: PlayerDoc[]) => string;
};

if (!cfg.liveops) die('This game has no live-ops adapter (klin.json "liveops").');
const A: Adapter = (await import(resolve(cfg.liveops))).adapter;
const SLUG = A.slug;
const CH = A.clickhouse.cli;
const SHARED = A.clickhouse.shared;
const QUERIES = A.queries;
const SELF = `bun ${import.meta.path}`;

// ---------- args ----------

const argv = process.argv.slice(2);
const flags = new Map<string, string[]>();
const pos: string[] = [];
const TAKES = ['stage', 'param', 'set', 'file', 'out', 'format', 'reason', 'chart'];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]!;
  if (!a.startsWith('--')) { pos.push(a); continue; }
  const [k, inline] = a.slice(2).split(/=(.*)/s, 2) as [string, string | undefined];
  const takes = TAKES.includes(k);
  if (!takes && !['yes', 'raw', 'open', 'allow-loss'].includes(k)) die(`unknown flag --${k}`);
  flags.set(k, [...(flags.get(k) ?? []), inline ?? (takes ? argv[++i]! : 'true')]);
}
const flag = (k: string) => flags.get(k)?.at(-1);
const stage = flag('stage') === 'dev' ? 'dev' : 'prod';

function die(msg: string, code = 2): never {
  console.error(msg);
  process.exit(code);
}

// ---------- telemetry ----------

const declaresGame = (ref: string) => {
  const path = existsSync(ref) ? ref : join(SHARED, `${ref}.sql`);
  return existsSync(path) && /^--\s*@param\s+game\b/m.test(readFileSync(path, 'utf8'));
};

function ch(args: string[]): number {
  const extra = ['--stage', stage];
  if (args[0] === 'sql' || args.slice(1).some(declaresGame)) extra.push('--param', `game=${SLUG}`);
  for (const p of flags.get('param') ?? []) extra.push('--param', p);
  for (const c of flags.get('chart') ?? []) extra.push('--chart', c);
  if (flag('format')) extra.push('--format', flag('format')!);
  if (flag('out')) extra.push('--out', flag('out')!);
  if (flags.has('open')) extra.push('--open');
  return spawnSync('bun', [CH, ...args, ...extra], { stdio: 'inherit', cwd: A.clickhouse.cwd }).status ?? 1;
}

const queryRef = (name: string) => {
  const own = join(QUERIES, `${name.replace(/\.sql$/, '')}.sql`);
  return existsSync(own) ? own : name;
};

function listQueries(): void {
  for (const f of readdirSync(QUERIES).filter((f) => f.endsWith('.sql')).sort()) {
    const head = readFileSync(join(QUERIES, f), 'utf8').split('\n').filter((l) => l.startsWith('--'));
    console.log(`${f.replace('.sql', '').padEnd(14)} ${head.find((l) => !l.includes('@'))?.replace(/^--\s?/, '') ?? ''}`);
  }
  console.log('\nAlso any shared query: dau, retention, level-funnel, version-health, revenue, ltv, flag-exposure.');
}

// ---------- DynamoDB ----------

let client: DynamoDBDocumentClient | undefined;
function db(): DynamoDBDocumentClient {
  if (client) return client;
  const who = spawnSync('aws', ['sts', 'get-caller-identity', '--query', 'Account', '--output', 'text'], { encoding: 'utf8' });
  if (who.stdout.trim() !== A.aws.account) die(`AWS credentials are not the game's account (${A.aws.account}): ${who.stdout.trim() || who.stderr.trim()}`);
  return (client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: A.aws.region })));
}
const table = (name: 'player-state' | 'game-entitlements') => A.aws.table(stage, name);
const backupKey = (id: string, at: number) => `opsbackup:${SLUG}:${id}:${at}`;

async function kvGet<T>(pk: string): Promise<T | null> {
  const r = await db().send(new GetCommand({ TableName: table('player-state'), Key: { pk }, ConsistentRead: true }));
  return r.Item ? (JSON.parse(r.Item.value as string) as T) : null;
}

async function* kvScan(prefix: string): AsyncGenerator<{ pk: string; value: string }> {
  let start: Record<string, unknown> | undefined;
  do {
    const r = await db().send(new ScanCommand({
      TableName: table('player-state'), FilterExpression: 'begins_with(pk, :p)',
      ExpressionAttributeValues: { ':p': prefix }, ExclusiveStartKey: start,
    }));
    for (const i of r.Items ?? []) yield { pk: i.pk as string, value: i.value as string };
    start = r.LastEvaluatedKey;
  } while (start);
}

const readPlayer = (id: string) => kvGet<PlayerDoc>(A.saveKey(id));
const print = (s: Record<string, unknown>) => Object.entries(s).forEach(([k, v]) => console.log(`  ${k.padEnd(9)} ${v}`));

/** Guard, back up, write with the server's rev check, so a live request in between makes this fail instead of being lost. */
export async function writePlayer(id: string, before: PlayerDoc, after: PlayerDoc): Promise<void> {
  A.upgrade(after);
  const changes = diff(before, after);
  console.log(`${stage} player ${id}\n${changes.join('\n') || '  (no change)'}`);
  if (!changes.length) return;
  const lost = A.losses(before, after);
  if (lost.length) {
    console.log(`\nThe player LOSES:\n  ${lost.join('\n  ')}`);
    if (!flags.has('allow-loss')) die('\nRefused: the player would lose something. Re-run with --allow-loss --reason "<why>" only if the user asked for exactly this.', 3);
    if (!flag('reason')) die('--allow-loss needs --reason "<why>"');
  }
  if (!flags.has('yes')) return console.log('\nDry run. Add --yes to write it. Ask the player to close the game first.');

  const at = Date.now();
  const dir = join(tmpdir(), 'klin-ops', SLUG, stage);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}-${at}.json`), JSON.stringify(before, null, 2));
  await db().send(new PutCommand({
    TableName: table('player-state'),
    Item: { pk: backupKey(id, at), value: JSON.stringify({ doc: before, by: process.env.USER ?? '?', reason: flag('reason') ?? 'ops edit' }) },
  }));
  after.rev = before.rev + 1;
  try {
    await db().send(new PutCommand({
      TableName: table('player-state'),
      Item: { pk: A.saveKey(id), value: JSON.stringify(after), rev: after.rev },
      ConditionExpression: 'rev = :rev OR attribute_not_exists(rev)',
      ExpressionAttributeValues: { ':rev': before.rev },
    }));
  } catch (err) {
    if ((err as Error).name === 'ConditionalCheckFailedException') die('The player changed since it was read (playing right now?). Nothing written; run again.', 3);
    throw err;
  }
  console.log(`\nWritten. Backup: ${backupKey(id, at)}`);
  console.log(`undo: ${SELF} save restore ${id} ${at} --stage ${stage} --allow-loss --reason "undo ${at}" --yes`);
}

// ---------- commands ----------

const HELP = `ops.ts (run from the game folder; --stage dev|prod, default prod)

Telemetry (ClickHouse, read-only)
  queries                          our queries
  q <name> [--param k=v]...        run one (ours, or shared: dau, retention, ...)
  report <name>... [--open]        one HTML page with charts
  sql "<SELECT ...>"               ad-hoc SQL

One player (id = Player ID in Settings)
  player <id>                      telemetry profile + save summary + purchases
  events <id> [--param limit=100]  latest events
  save get <id> [--raw|--out f]    the save
  save edit <id> --set a.b=v ...   change fields           } dry run unless --yes;
  save set <id> --file f.json      replace the save        } refuses any loss unless
  save unlock <id> [--set ...]     ${A.unlockHelp ?? 'unlock'}    } --allow-loss --reason
  save restore <id> <backupAt>     put a backup back
  save backups <id>                backups ops took
  entitlements <id>                server purchase grants

Everyone
  saves stats                      scan every save: steps, levels, what is open`;

async function main(): Promise<void> {
  const [cmd, sub, ...rest] = pos;
  switch (cmd) {
    case 'queries': return listQueries();
    case 'q': process.exit(ch(['run', queryRef(sub ?? die('q needs a query name'))]));
    case 'report': process.exit(ch(['report', ...[sub ?? die('report needs query names'), ...rest].map(queryRef)]));
    case 'sql': process.exit(ch(['sql', sub ?? die('sql needs a query')]));
    case 'events':
      flags.set('param', [`id=${sub ?? die('events needs a player id')}`, ...(flags.get('param') ?? [])]);
      process.exit(ch(['run', queryRef('player-events')]));
    case 'player': {
      const id = sub ?? die('player needs a player id');
      flags.set('param', [`id=${id}`]);
      flags.set('format', ['Vertical']);
      ch(['run', queryRef('player')]);
      const d = await readPlayer(id);
      console.log(`\nServer save (${stage}): ${d ? '' : 'none'}`);
      if (d) print(A.summary(A.upgrade(d), Date.now()));
      return entitlements(id);
    }
    case 'entitlements': return entitlements(sub ?? die('entitlements needs a player id'));
    case 'save': return save(sub, rest);
    case 'saves': return sub === 'stats' ? stats() : die(HELP);
    default: console.log(HELP);
  }
}

async function entitlements(id: string): Promise<void> {
  const r = await db().send(new GetCommand({ TableName: table('game-entitlements'), Key: { playerId: id, gameId: SLUG }, ConsistentRead: true }));
  console.log(`\nEntitlements (${stage}): ${r.Item ? JSON.stringify(r.Item, null, 2) : 'none'}`);
}

async function save(sub: string | undefined, rest: string[]): Promise<void> {
  const id = rest[0] ?? die(`save ${sub ?? '<get|edit|set|unlock|restore|backups>'} needs a player id`);
  if (sub === 'backups') {
    let n = 0;
    for await (const i of kvScan(`opsbackup:${SLUG}:${id}:`)) {
      const at = Number(i.pk.split(':').at(-1));
      const b = JSON.parse(i.value) as { by?: string; reason?: string };
      console.log(`${at}  ${new Date(at).toISOString()}  ${b.by ?? '?'}: ${b.reason ?? ''}`);
      n++;
    }
    return void (n || console.log('none'));
  }
  const before = await readPlayer(id);
  if (!before) die(`no ${stage} save for ${id}`, 1);
  A.upgrade(before);
  const after = structuredClone(before);
  switch (sub) {
    case 'get':
      if (flag('out')) return void (writeFileSync(flag('out')!, JSON.stringify(before, null, 2)), console.log(`wrote ${flag('out')}`));
      if (flags.has('raw')) return console.log(JSON.stringify(before, null, 2));
      console.log(`${stage} player ${id}`);
      return print(A.summary(before, Date.now()));
    case 'edit':
      if (!flags.has('set')) die('save edit needs --set path=value');
      applySets(after);
      return writePlayer(id, before, after);
    case 'set':
      return writePlayer(id, before, { ...JSON.parse(readFileSync(flag('file') ?? die('save set needs --file'), 'utf8')), rev: before.rev });
    case 'unlock':
      if (!A.unlock) die('This game has no unlock.');
      A.unlock(after);
      applySets(after);
      return writePlayer(id, before, after);
    case 'restore': {
      const at = Number(rest[1] ?? die('save restore needs <player id> <backupAt>'));
      const b = await kvGet<{ doc: PlayerDoc }>(backupKey(id, at));
      if (!b?.doc) die(`no backup ${backupKey(id, at)}`, 1);
      return writePlayer(id, before, { ...b.doc, rev: before.rev });
    }
    default: die(HELP);
  }
}

function applySets(d: PlayerDoc): void {
  for (const s of flags.get('set') ?? []) {
    const at = s.indexOf('=');
    if (at < 1) die(`bad --set ${s}`);
    setPath(d, s.slice(0, at), s.slice(at + 1));
  }
}

async function stats(): Promise<void> {
  const docs: PlayerDoc[] = [];
  for await (const i of kvScan(A.savePrefix)) docs.push(A.upgrade(JSON.parse(i.value) as PlayerDoc));
  console.log(`${A.label ?? SLUG} · ${stage} · server saves (every platform; test accounts included)`);
  console.log(A.stats ? A.stats(docs) : `saves ${docs.length}`);
}

await main();
