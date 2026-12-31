# StockRoom: test and security scan results

Run on 31 December 2026 against `main`, commit `16f00a9`.

## Automated tests (`npm test`)

| Test file | Passed |
| --- | --- |
| test/api.test.ts | 15 |
| test/counts.test.ts | 4 |
| test/normalise.test.ts | 8 |
| **Total** | **27 of 27** |

The database tests (including the parallel-entry test) and the build were not part of this run. See GitHub Actions for those: https://github.com/Sravani1693/stockroom-project/actions

## Dependency security scan (`npm audit`)

This checks third-party packages listed in the root project. It is not a penetration test or a code security review.

| Scope | Critical | High | Moderate | Total |
| --- | --- | --- | --- | --- |
| All dependencies | 3 | 6 | 7 | 16 |
| Production only (`--omit=dev`) | 0 | 6 | 4 | 10 |

- Critical findings are in development tools: vite, vitest and tinypool.
- High findings in the production scan: exceljs, unzipper, prisma, @prisma/config, effect and deepmerge-ts.

## Status

These findings are **open**. Upgrades, including breaking ones, need to be tested before release. File import, which uses exceljs, is switched off on staging.
