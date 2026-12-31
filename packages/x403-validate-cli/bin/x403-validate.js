#!/usr/bin/env node
import { run } from "../src/cli.js";

process.exitCode = await run(process.argv.slice(2));
// A timed-out stdin reader must not keep the process alive.
if (process.stdin.isPaused?.() === false) process.stdin.destroy();
