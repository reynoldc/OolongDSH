import {createHash} from 'node:crypto';
import {getProvider} from './providers/index.js';

/** Discovery scope is independent of extraction identity: narrowing a scope never reparses unchanged files. */
export function scopeSignature(providerId, options) {
  const provider = getProvider(providerId);
  const dirs = options.sourceDirs.length ? options.sourceDirs : provider.defaultSourceDirs;
  const canonical = values => [...new Set(values.map(value => value.replace(/\\/g, '/').toLowerCase()))].sort();
  return createHash('sha1').update(JSON.stringify({dirs: canonical(dirs), excludes: canonical([...provider.excludeDirs, ...options.excludes]),
    extensions: provider.extensions, patterns: provider.excludeFiles.map(String), maxFileBytes: provider.maxFileBytes})).digest('hex');
}
