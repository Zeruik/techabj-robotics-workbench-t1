# Contributing

1. Use a supported Node.js runtime and Python 3.10 or newer.
2. Install locked dependencies with `npm ci`.
3. Run `npm run test:unit`, `python -m unittest discover -s tests -p 'test_*.py'`, `npm test`, `npm run build`, and `npm audit --audit-level=high` before proposing a change.
4. Add a focused regression for user-visible behavior or engineering calculations. Keep fixtures synthetic or sourced with a clear license; never commit local robot files without permission.
5. Run `npm run audit:release -- --stage` and inspect the SHA-256 manifest and exact allowlist candidate before publication.

Keep collision sampling and model assumptions explicit in UI copy and documentation. Do not describe a discrete estimate as a continuous motion guarantee or a validated physical model.
