/**
 * Index-backed filesystem discovery.
 *
 * This bundle replaces `@deepseek-ai/dsh-tool-fs-search` as one unit, because
 * the registry rejects two registrations of the same tool name in one scope:
 * splitting `glob` here and `grep` there would either collide or silently lose
 * one of them. So mount *this* row instead of `tool-fs-search`, and both tools
 * come from the same place with the same schema.
 *
 * - `glob` answers from a path index (`./lib/glob.js`).
 * - `grep` delegates to the shipped implementation and only changes the argv it
 *   runs with, adding the directory and binary-extension excludes
 *   (`./lib/grep.js`).
 * - `ctx.searchIndex` is mounted separately by the bundle patch, on the host
 *   plane, so one index serves every preset (`./lib/service.js`).
 *
 * @module @local/dsh-search-index
 */

import z from '@deepseek-ai/schemastery';
import { DEFAULT_EXCLUDES, DEFAULT_EXCLUDE_EXTENSIONS, DEFAULT_TTL_MS } from './store.js';
import { applyGlobTool, GLOB_MAX_RESULTS } from './glob.js';
import { applyGrepTool, BINARY_EXTENSIONS } from './grep.js';
import { applySearchIndexTool } from './tool.js';
import {applyLogEvidenceTool} from './log-evidence.js';
import {applyEfficiency} from './efficiency.js';
import {applySymbolTools} from './symbols/tool.js';

export const name = 'search-index';

/** Services required before this plugin can activate. */
export const inject = ['tools', 'systemPrompt', 'workingDirectory', 'subprocess', 'searchIndex', 'fs'];
// `symbolIndex` is deliberately NOT in `inject`: it is optional (see applySymbolTools above).

/** Cordis requires a Schemastery schema, not the tool-parameter DSL. */
const Config = z.object({
  glob: z.boolean().default(true),
  grep: z.boolean().default(true),
  management: z.boolean().default(true),
  symbols: z.boolean().default(true),
  globMaxResults: z.number().step(1).min(1).default(100),
  grepMaxMatches: z.number().step(1).min(1).default(250),
  grepMaxLineBytes: z.number().step(1).min(1).default(2000),
  excludes: z.array(z.string()).default([...DEFAULT_EXCLUDES]),
  binaryExtensions: z.array(z.string()).default([...DEFAULT_EXCLUDE_EXTENSIONS]),
  timeoutMs: z.number().step(1).min(1).default(30000),
  graceMs: z.number().step(1).min(0).default(3000),
  rawOutputMaxBytes: z.number().step(1).min(1).default(32 * 1024 * 1024),
});

/**
 * Plugin body for the tool half.
 * @param {import('@deepseek-ai/cordis').Context} ctx - owning context.
 * @param {object} config - resolved configuration.
 * @returns {Promise<void>} resolves once the enabled tools are registered.
 */
export async function apply(ctx, config) {
  const excludes = config.excludes ?? DEFAULT_EXCLUDES;
  const caps = {
    maxResults: config.globMaxResults ?? GLOB_MAX_RESULTS,
    maxMatches: config.grepMaxMatches ?? 250,
    maxLineBytes: config.grepMaxLineBytes ?? 2000,
    excludes,
    binaryExtensions: config.binaryExtensions ?? DEFAULT_EXCLUDE_EXTENSIONS ?? BINARY_EXTENSIONS,
    timeoutMs: config.timeoutMs ?? 30_000,
    graceMs: config.graceMs ?? 3_000,
    rawOutputMaxBytes: config.rawOutputMaxBytes ?? 32 * 1024 * 1024,
  };
  if (config.glob !== false) await applyGlobTool(ctx, caps);
  if (config.grep !== false) await applyGrepTool(ctx, caps);
  if (config.management !== false) await applySearchIndexTool(ctx);
  // Source symbol tools ride with the management group. They are skipped (not failed) when
  // the Host has no symbolIndex service, so an older patch keeps working unchanged.
  if (config.management !== false && config.symbols !== false && ctx.get('symbolIndex') !== undefined) await applySymbolTools(ctx);
  // The disabled bare Host row only publishes the settings UI. New tools and
  // guidance belong to standard/UE scopes, never a competing global catalog.
  if (config.glob !== false || config.grep !== false || config.management !== false) {
    applyLogEvidenceTool(ctx);
    applyEfficiency(ctx);
  }
}

export { Config };
export { DEFAULT_EXCLUDES, DEFAULT_EXCLUDE_EXTENSIONS, DEFAULT_TTL_MS, BINARY_EXTENSIONS };
