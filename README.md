# Stock counts with approval (Week 3)

A count records what was found. A difference stays PENDING with no stock movement until approved.

## Run
Needs Node.js 22 and Docker Desktop.

    docker compose up -d
    cp .env.example .env
    npm install
    npm run setup
    npm test
    npm run dev

`npm test` and `npm run setup` clear the tables. Use a local practice database only.

## API
Header `x-user-id`: `staff`, `manager` or `admin` (development only).

- `POST /api/v1/counts` with `{"productId":"cable","siteId":"hz","countedQuantity":8}`
  (phones: send `"serials": [...]` instead of `countedQuantity`)
- `POST /api/v1/counts/{id}/approve` with `{"reason":"miscount"}`

## Decisions
- The person counting never receives the system figure (R24).
- Missing or other-site units need central store or admin (rule 6).
- Approval applies the difference, so later sales are not overwritten (R26).
- Missing units become WRITTEN_OFF (a state added here; confirm with the team).
