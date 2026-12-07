/**
 * The bundled entry Mosim's core runs under node: a `HeadlessInput` JSON on stdin, a JSON array
 * of `HeadlessIssue` on stdout.
 */
import type { HeadlessInput } from "./headless";
import { lintHeadless } from "./headless";

const chunks: Buffer[] = [];
process.stdin.on("data", (chunk: Buffer) => chunks.push(chunk));
process.stdin.on("end", () => {
  try {
    const input = JSON.parse(Buffer.concat(chunks).toString("utf8")) as HeadlessInput;
    process.stdout.write(JSON.stringify(lintHeadless(input)));
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
    process.exitCode = 1;
  }
});
