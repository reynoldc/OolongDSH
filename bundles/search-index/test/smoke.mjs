// The former fake-registry ProjectH smoke did not load presets and depended on
// NODE_PATH (which ESM does not honour). Retained only as a migration notice.
// Use the actual Electron fixture tests, which do not mutate real caches:
//   node --test ../../tests/runtime.test.mjs ../../tests/index-runtime.test.mjs
console.log('Legacy smoke retired. Run tests/runtime.test.mjs and tests/index-runtime.test.mjs from the repository root.');
