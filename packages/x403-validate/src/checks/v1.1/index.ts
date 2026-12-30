/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
import type { RegisteredCheck } from "../types.js";
import { staticChecks } from "./static.js";
import { serverChecks } from "./server.js";
import { sandboxChecks } from "./sandbox.js";

export const checksV11: RegisteredCheck[] = [...staticChecks, ...serverChecks, ...sandboxChecks];