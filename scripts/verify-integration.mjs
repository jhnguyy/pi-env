#!/usr/bin/env node
import { fullVerificationPlan } from "./verification-plan.mjs";
import { runPlan } from "./verification-runner.mjs";

process.exitCode = runPlan(fullVerificationPlan(process.argv.slice(2)), {
  reportDirectory: process.env.PI_ENV_REPORT_DIR,
});
