#!/usr/bin/env node
// R06 rsi-runner CLI entrypoint.
import { createSupervisor } from './supervisor.mjs';

const supervisor = createSupervisor();
await supervisor.start();

let stopping = false;
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    if (stopping) return;
    stopping = true;
    await supervisor.stop();
    process.exit(0);
  });
}
