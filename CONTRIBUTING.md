# Contributing to sprite-atlas-forge

Contributions are welcome! Please keep the project true to its core principles:

1. **Zero external dependencies**: Only Node.js built-in modules (`node:*`) are allowed.
2. **ESM only**: Use standard ES modules (`.mjs`) compatible with Node.js 20+.
3. **Verify everything**: Run `npm test` before opening a pull request, and add tests in `test/run.mjs` for any new PNG feature, packing heuristic, or engine exporter.

## Local Development

```bash
node test/run.mjs
node bin/sprite-atlas.mjs demo --out /tmp/atlas-dev
node bin/sprite-atlas.mjs preview /tmp/atlas-dev
```
