// Test only: what a person reads off the server's log at the first run.
import type { RecordingLogger } from '../contracts/testing/logger.ts';

/** The setup code the server last wrote to its log. */
export function setupCodeIn(logger: RecordingLogger): string {
  const codes = logger.entries.flatMap(
    ({ message }) => message?.match(/setup code: (\S+)$/)?.slice(1) ?? [],
  );
  const last = codes.at(-1);
  if (last === undefined) throw new Error('No setup code in the log.');
  return last;
}
