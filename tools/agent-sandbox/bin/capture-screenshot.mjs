#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [specPath, outputArg] = process.argv.slice(2);
if (!specPath || !outputArg) {
  console.error("Usage: capture-screenshot.mjs SPEC.json OUTPUT.png");
  process.exit(2);
}

const spec = JSON.parse(await fs.readFile(specPath, "utf8"));
const allowedOrigins = new Set((process.env.SCREENSHOT_ALLOWED_ORIGINS || "")
  .split(",").map(origin => origin.trim()).filter(Boolean).map(origin => new URL(origin).origin));
if (!allowedOrigins.size) throw new Error("Set SCREENSHOT_ALLOWED_ORIGINS to the exact origins the host may capture");
if (!spec || typeof spec.url !== "string") throw new Error("Screenshot spec requires a url");
const target = new URL(spec.url);
if (!allowedOrigins.has(target.origin)) throw new Error(`Origin is not allowed: ${target.origin}`);
const width = Number(spec.viewport?.width ?? 1280);
const height = Number(spec.viewport?.height ?? 800);
if (![width, height].every(n => Number.isInteger(n) && n >= 320 && n <= 3840)) {
  throw new Error("viewport width and height must be integers from 320 to 3840");
}
const { chromium } = await import("playwright");
const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  await context.route("**/*", route => {
    try {
      return allowedOrigins.has(new URL(route.request().url()).origin) ? route.continue() : route.abort();
    } catch {
      return route.abort();
    }
  });
  const page = await context.newPage();
  await page.goto(spec.url, { waitUntil: spec.waitUntil || "networkidle", timeout: 60000 });
  if (spec.waitFor) await page.locator(spec.waitFor).waitFor({ timeout: 30000 });
  const output = path.resolve(outputArg);
  await fs.mkdir(path.dirname(output), { recursive: true });
  await page.screenshot({ path: output, fullPage: Boolean(spec.fullPage) });
  console.log(output);
} finally {
  await browser.close();
}
