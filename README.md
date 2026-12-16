# StockRoom - Zenmark Digital (Week 2: Ledger, Items and Data Load)

Task: a BullMQ background job loads the client data file and produces a row-by-row report of
loaded, corrected and skipped rows. Loading twice gives the same result.

## What is here
| File | Purpose |
|---|---|
| `backend/src/normalise.ts` | All cleaning rules (brand, category, model, IMEI check digit, negatives, demo, duplicates). Pure code, fully unit-tested. |
| `backend/src/loader.ts` | Writes products, units and an append-only ledger to PostgreSQL. Safe to run twice (idempotency keys). |
| `backend/src/queue.ts`, `worker.ts` | BullMQ queue `stock-load` and its worker. |
| `backend/src/server.ts` | `POST /api/v1/imports`, `GET /api/v1/imports/:id`, `GET /api/v1/imports/:id/report[?format=csv]`, `GET /api/v1/health`. |
| `backend/prisma/schema.prisma` | Company, Site, Product, Unit, StockBalance, StockTxn (ledger), LoadRun, LoadRow. |
| `DECISIONS.md` | Decision log and questions to send Mr. Tandon. |

## Run it (Windows/Mac/Linux). Needs Node 22, Docker Desktop, Git.
```bash
docker compose up -d                      # PostgreSQL + Redis
cd backend
cp .env.example .env                      # Windows: copy .env.example .env
npm install
npx prisma migrate dev --name init        # creates the tables
npm test                                  # unit tests

# 1) Look at the file WITHOUT any database (the "Start here" step of the task)
npm run dry-run -- "C:\path\to\ZD_STOCK_EXPORT_19NOV.xlsx"

# 2) Real run through BullMQ: open two terminals in backend/
npm run dev                               # terminal 1: API
npm run worker                            # terminal 2: BullMQ worker
curl -F "file=@ZD_STOCK_EXPORT_19NOV.xlsx" http://localhost:3000/api/v1/imports      # returns runId
curl http://localhost:3000/api/v1/imports/<runId>                                    # status
curl "http://localhost:3000/api/v1/imports/<runId>/report?format=csv" -o report.csv  # open in Excel

# 3) Prove idempotency: upload the same file again, compare the two reports and the DB counts
npx prisma studio                         # Unit and StockTxn counts must be unchanged after run 2
```
Expected on the supplied file: 2,148 rows read = 2,100 loaded/corrected + 48 skipped (duplicates), total 2,148.

## Submit
1. Clone the team repo (`Sravani1693/stockroom-project` in your screenshot), then `git checkout -b week2-data-load`.
2. Copy this project in (keep `.gitignore`; never commit the .xlsx or `.env`). Commit from YOUR OWN GitHub account.
3. `git push -u origin week2-data-load`, open a Pull Request, ask a teammate to review (rule A.4).
4. On LogicVeda: Projects > Week 2 > "Add a link to your work" (paste the PR link) > tick the three "Done when" boxes > "Mark as done".
5. Send the weekly update (due Fri 18 Dec, 6 pm): finished / next / blocking.
