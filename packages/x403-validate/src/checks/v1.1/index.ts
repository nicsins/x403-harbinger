/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
import type { RegisteredCheck } from "../types.js";
import { staticChecks } from "./static.js";
import { serverChecks } from "./server.js";
import { serverErrorChecks } from "./server-errors.js";
import { sandboxChecks } from "./sandbox.js";
import { sandboxExtendedChecks } from "./sandbox-extended.js";
import { sandboxSecurityChecks } from "./sandbox-security.js";
import { serverSecurityChecks } from "./server-security.js";

export const checksV11: RegisteredCheck[] = [
  ...staticChecks,
  ...serverChecks,
  ...serverErrorChecks,
  ...serverSecurityChecks,
  ...sandboxChecks,
  ...sandboxExtendedChecks,
  ...sandboxSecurityChecks,
];