# StockRoom: Design Document

Project: StockRoom, Release 1.0 (Zenmark Digital, Lucknow)
Based on: BRD LV/DEL/BRD/2026-117 v1.0
Status: DRAFT v0.1, complete for review (not yet approved)

## 1. Main tables

Supporting tables (units, brands, purchase orders, transfers, counts, service dispatches, load reports) are in section 8. Every table below carries `company_id` (BRD R3, Annexure A.2), so a request for another company's record returns "not found".

| Table | Purpose (one line) |
|---|---|
| `companies` | One row per tenant company; Zenmark Digital is the first, and every other table points back here. |
| `sites` | The nine physical sites per company (eight stores plus the central store), e.g. HZ, AM, AL, GN, IN, MH, KN1, KN2, CS. |
| `locations` | Places that hold stock: sellable, demo and faulty shelves at each site, plus company-wide places such as in transit, each service centre and sold. |
| `staff` | One login per person, with one role and one or more sites, switchable off the same day and never deleted. |
| `items` | The model master: brand, category, model, variant, HSN, MRP, and whether serial-tracked or quantity-tracked. |
| `movements` | Append-only ledger of every stock change (item, from/to location, quantity, type, reason, user, time); never edited, corrected only by a reversing entry. |

## 2. Company scoping and tenant isolation

### 2.1 Rule
Every table has `company_id` (NOT NULL). A request for a record of another company returns 404 "not found", exactly as for a record that does not exist, never 403, so the answer reveals nothing (BRD Annexure A.2, acceptance test 1).

### 2.2 Four layers, so one mistake does not leak data
1. **Tenant comes from the token, never from the request.** Login issues a token holding `staff_id`, `company_id`, `role` and site ids. Any `companyId` sent in a body or URL is ignored.
2. **One data-access wrapper.** All queries go through a tenant-scoped Prisma client (a Prisma extension) that adds `company_id = :tenant` to every read and write. Code that talks to the database directly is not allowed in pull requests.
3. **PostgreSQL row-level security.** Each request runs in a transaction that sets `app.company_id`, and policies on every table allow only rows where `company_id` matches it. Even a forgotten filter in code returns nothing.
4. **Composite foreign keys.** Child tables reference `(company_id, parent_id)`, so a row of company A cannot point at a row of company B at all.

### 2.3 Related rules
- Uniqueness is per company: `(company_id, serial value)`, `(company_id, site code)`, `(company_id, note number)`.
- Cache keys in Redis, Socket.io rooms (`co:{companyId}:item:{itemId}`) and BullMQ job payloads all carry `company_id`, so live updates and background jobs cannot cross companies.
- Staff emails are unique across the installation, so the fixed `POST /api/v1/auth/login` can find the company from the email alone. (Assumption, listed in section 12.)
- Accounts (Viewer) and managers see all sites but act only at their own sites (R2). This is checked on the server through `staff_sites`, not only hidden in the screen.
- Nothing is deleted. Staff, sites, items and units are made inactive, so a leaver is switched off the same day (R4, business rule 10).

### 2.4 Who may do what (server-enforced)

| Action | Roles allowed |
|---|---|
| Users, sites, settings; convert demo to open box (R33); large adjustments; mark sold unit back to stock (rule 7) | Administrator |
| Receive against PO, dispatch transfers, counts at central store, approve counts with a missing or foreign unit (rule 6) | Central Store, Administrator |
| Faulty units, service dispatch, replacements | Service and Returns |
| Mark sealed unit as demo (R31); receive transfers; close a transfer with a shortfall, with a note (rule 5); approve ordinary count differences | Store Manager (own site) |
| Look up, mark sold, count | Store Staff (own site) |
| Read-only | Viewer |

## 3. Immutable movement ledger

### 3.1 Principle
Stock changes only by inserting a row into `movements` (BRD R9, R10). No screen or API overwrites a quantity. A row is never updated or deleted; mistakes are corrected by a new reversing row.

### 3.2 Locations carry the state
To keep every change a movement, the unit's "state" is the kind of location it sits in. `locations.kind` is one of: `SELLABLE`, `DEMO`, `FAULTY`, `TRANSIT`, `SERVICE_CENTRE` (one per named centre), `RETURNED_TO_BRAND`, `SOLD`, and `UNALLOCATED` (used only by the data load, section 6). Only the first three belong to a site. Each site has one location of each kind it needs. Sealed and open-box units sit in `SELLABLE` (open box is a flag on the unit); only `SELLABLE` counts as stock for sale (business rules 1 and 4). Marking a unit demo or faulty is then a move between two locations, so it is recorded, attributed and reversible like any other change. A sale moves the unit to the company-wide `SOLD` location, so every unit is always in exactly one place (BRD section 4).

### 3.3 Columns of `movements`

| Column | Notes |
|---|---|
| `id` | Primary key, bigserial, gives a total order. |
| `company_id` | Tenant. Part of every index and every query. |
| `item_id` | Which model. |
| `unit_id` | Nullable. Set for serial-tracked items, where quantity is always +1 or -1 (business rule 1). |
| `location_id` | Where the stock is added or removed. |
| `qty_delta` | Signed integer, never 0. |
| `type` | Enum: `OPENING`, `RECEIPT`, `TRANSFER_OUT`, `TRANSFER_IN`, `SALE`, `STATE_CHANGE`, `ADJUSTMENT`, `REVERSAL`. |
| `reason` | Fixed list from business rule 9 (damaged, theft suspected, miscount, found, wrong unit received, other). Required for adjustments and reversals. |
| `note` | Free text. Mandatory when reason is `other`. |
| `ref_type`, `ref_id` | The document that caused it: receipt, transfer, count, or bill number for a sale. |
| `reverses_id` | Nullable, UNIQUE. Points at the movement this row cancels, so one movement can be reversed only once. |
| `idempotency_key` | UNIQUE per company. Same request sent twice is applied once (also makes a repeated data load safe, R40). |
| `created_by` | Staff id. |
| `created_at` | Server time, set by the database. |

There is no `updated_at`: rows do not change.

### 3.4 How movements pair up
Every operation writes balanced legs in one database transaction, so stock is never created or lost on the way.

- **Receipt:** one `RECEIPT` leg (+) into the central store's sellable location.
- **Dispatch:** `TRANSFER_OUT` (-) at the sender and a `+` into the transfer's transit location. Stock on the van shows as in transit, at neither site (R19).
- **Receive:** `TRANSFER_IN` takes stock out of transit (-) and into the destination (+) for what actually arrived. Anything left in transit after receiving is the shortfall; it stays visible until closed with a reason and manager's note (R20, rule 5). A transfer already received cannot be received again, because its transit balance is zero and its idempotency key is used.
- **Count adjustment:** `ADJUSTMENT` rows, written only after approval (R25, rule 6).
- **Sale:** one `SALE` leg (-), with the bill number in `ref_id`. Billing stays in the old package (scope 5.2).

### 3.5 Making immutability real
- The application database role is given INSERT and SELECT on `movements`, and no UPDATE or DELETE.
- A trigger also raises an error on any UPDATE or DELETE, so even a mistake in code or a migration cannot rewrite history.
- Prisma cannot express triggers or CHECK constraints, so these go in a hand-written SQL migration kept in the repository.
- A reversal is a new `REVERSAL` row with the opposite `qty_delta` and `reverses_id` set. Only roles allowed by the rules can create it (for example, marking a sold unit back to stock needs an administrator, rule 7).

### 3.6 Current stock without scanning the whole ledger
`stock_balances` (company, item, location, qty) is a running figure updated in the same transaction as each movement. It is derived data: it can always be rebuilt by summing `movements`, and a nightly job compares the two. The stock card with running balance (R12) is a query over `movements` ordered by `id`.

### 3.7 Never below zero, and no lost updates
- `stock_balances.qty` has `CHECK (qty >= 0)` (R11).
- Updates are written as one atomic statement, `UPDATE ... SET qty = qty + :delta WHERE ... AND qty + :delta >= 0`. If no row is changed, the operation fails cleanly. Two stores claiming the last unit: one wins, the other is told it is gone (R13).
- For serial-tracked units, moving a unit is a conditional update on the unit's current location (`WHERE id = :unit AND location_id = :expected`). Fifty simultaneous attempts on one unit give exactly one success (acceptance test 3).
- A unique constraint on (company, serial) stops the same serial being received twice (R28, acceptance test 4).

### 3.8 Open points that affect this section
- Open point 4 (how a sale reaches the system): the `SALE` movement is ready for either a scan at the store or a bill-number entry; the choice only changes the screen.
- Open point 2 (store-to-store transfers): the same transfer legs work through the central store or directly, so the ledger does not change.
- Open point 1 (televisions at stores): decides whether `items.tracking` is serial or quantity for TVs; no ledger change.

## 4. Serial-tracked units

### 4.1 Tables
- `units`: one row per physical unit (R27, R28). Columns: `id`, `company_id`, `item_id`, `location_id` (always exactly one), `is_open_box`, `is_active`, `brand_purchase_date`, `received_via` (receipt line or load row), `version` (for optimistic locking), timestamps.
- `unit_identifiers`: `unit_id`, `kind` (`IMEI1`, `IMEI2`, `MAKER_SERIAL`), `value`, `last5`. Unique on `(company_id, value)`, so the same serial can never exist twice or be received twice. The unit's identity is its first IMEI; the second IMEI and the maker's serial are stored and searchable (rule 2). `last5` is indexed for search by the last five digits (R7).
- `serial_holds`: serial numbers that failed a check (wrong length, failed check digit, duplicate) and are held for correction, not rejected silently (rule 3). Columns: value, source, reason, status (open or resolved), who resolved it.

### 4.2 State
State is derived, not stored twice: it comes from the unit's location kind plus `is_open_box` (sealed or open box in `SELLABLE`; demo; faulty; at service centre; returned to brand; sold). Sellable means `SELLABLE` only (rule 4).

### 4.3 Demo units can never be sold as new
- A manager marks a sealed unit as demo by moving it from `SELLABLE` to `DEMO` (R31). It no longer counts as stock.
- A `SALE` movement is allowed only when the unit is in a `SELLABLE` location. This is checked in the service and again by a database trigger, so it holds by any route, including a future screen or import (R32, acceptance test 2).
- Only an administrator can convert demo to open box: the unit moves back to `SELLABLE` with `is_open_box = true` and a reason (R33).

### 4.4 Checks on every serial
1. IMEIs are 15 digits and must pass the check-digit (Luhn) test. Failures go to `serial_holds`.
2. Laptops and TVs have alphanumeric maker serials; these are checked only for uniqueness.
3. Search by scan, full number, model, or last five digits returns results from an index, not a table scan.

## 5. Other flows

### 5.1 Receiving (R14 to R17, R29)
- `purchase_orders` and `po_lines` hold what was ordered. Each delivery is a `receipt` with `receipt_lines`; serial-tracked lines also record each unit scanned.
- Over-receipt is refused (R16): `po_lines.received_qty` is increased only by a conditional update (`WHERE received_qty + :n <= ordered_qty`). Two people receiving at once cannot together exceed the order.
- The distributor's Excel list is uploaded (any layout; the user maps the serial column) into `serial_list_rows`. The receipt screen compares scanned serials with the list and shows missing and extra (acceptance test 4). Part deliveries are normal.

### 5.2 Transfers (R18 to R22)
- `transfers` header (note number, from, to, vehicle, driver, status) and `transfer_lines` (item, quantity, unit). Status runs `DISPATCHED`, then `RECEIVED` or `RECEIVED_WITH_SHORTFALL`, then `CLOSED`.
- Dispatch and receive write the paired movements in section 3.4. Receive checks status inside the transaction, so a transfer cannot be received twice (acceptance test 6).
- A missing or different unit needs a manager's note to close (rule 5). Store-to-store is the same code with a different "to" site; whether it is allowed is a setting, pending open point 2.

### 5.3 Counts and adjustments (R23 to R26)
- `counts` (site, scope such as rack or item group, status) and `count_lines`. The counter's screen and API never return the system figure (R24).
- When a line is first counted the system records a snapshot of the expected figure. At approval the difference is calculated against the snapshot plus any movements since, so sales can carry on during a count (R26).
- A difference becomes an `ADJUSTMENT` movement only on approval, with a reason from the fixed list (rule 9). Missing units or units belonging to another site can be approved only by the central store in-charge or an administrator (rule 6, acceptance test 9).

### 5.4 Faulty units and service centres (R35 to R37)
- Service centres are locations of kind `SERVICE_CENTRE`. `brands.doa_days` defaults to 7 (rule 8).
- `service_dispatches` and `service_dispatch_lines` record centre, note number, unit, fault, job sheet or RMA, and purchase date. The line stays open until a replacement is received.
- When the replacement arrives it is received against the old unit: the old unit moves to `RETURNED_TO_BRAND`, the line closes and `replacement_unit_id` is set (R37). The Monday list with days outstanding by brand and centre is a query over open lines (R36). Open point 6 decides which purchase date the replacement carries.

### 5.5 Live updates
After a transaction commits, the server publishes a message through Redis to a Socket.io room for that company and item. Other sites see the new figure within seconds without refreshing. Messages carry only the item and site, and the screen then fetches the figure.

## 6. Loading ZD_STOCK_EXPORT_19NOV.xlsx

The file has 2,148 data rows and 16 columns: model, brand, category, MRP, nine site quantities, serials, demo, distributor. Numbers below come from a first profile of the file.

### 6.1 Approach
1. **Stage.** Read the file into `load_runs` and `load_staging` exactly as received, with the row number and the file's SHA-256.
2. **Clean and classify.** Apply the rules in 6.2 and give every row one outcome: `LOADED`, `CORRECTED` (with the stated correction) or `LEFT_OUT` (with the reason). The totals of the three must equal 2,148 (acceptance test 7).
3. **Dry run and report.** Produce the row-by-row report (R39) and send it to the client. Nothing is committed until Mr. Qureshi and Accounts agree the rules.
4. **Commit.** A BullMQ job writes `OPENING` movements and units in batches inside transactions. Each movement has an idempotency key built from the file hash, row number, site and unit, so loading the same file twice changes nothing (R40).

### 6.2 What was found and how each is handled (proposals, to be agreed)

| Finding in the file | Proposed handling |
|---|---|
| MODEL holds brand, model, storage and colour in any order. About 648 rows repeat a description already seen, when case and spacing are ignored, and more will once word order is handled. | Parse into model, RAM, storage and colour using a colour list and storage patterns; build one canonical key per item. Rows with the same key are merged into one item, quantities added per site, and each merged row is listed. Rows that cannot be parsed confidently go on a review list for the client. |
| BRAND has 42 spellings (case differences and short forms such as "Generi", "Zenmar", "Volt", "Pix"). | Normalise case, then map through an alias table. The alias table goes to the client for confirmation. |
| CAT has 13 spellings and is blank on 163 rows. | Map to MOBILE, LAPTOP, TV or ACCESSORY. For blanks, infer from serial pattern and model words (for example "CABLE", "CHARGER"); report each as `CORRECTED`, and send doubtful ones to the review list. A wrong category matters because it decides whether an item is serial-tracked. |
| MRP is blank or zero on 121 rows. | Fill from another row of the same item if one exists (`CORRECTED`); otherwise load the item with MRP empty and flagged. No MRP is invented. |
| 33 rows have a negative quantity at some site. | Stock cannot be negative (R11). Load that site as 0 and record the original value in the report. The client confirms; no other site is adjusted to compensate. |
| DIST has 12 spellings, which look like four distributors (Gomti Infotech, Awadh Telecom, Ganga Digital, Kanpur Mobile Agency / KMA). | Map to four distributors through an alias table, confirmed by the client. |
| DEMO is "1" (144 rows), "Y" (73 rows) or "1 at HZ" (64 rows). Only the last names a site. | "1 at HZ" puts one unit of that model in HZ's `DEMO` location. For "1" and "Y" we need the client to say where the demo unit is (question 4 in section 12). |
| SERIALS is one cell for all sites. 321 rows have text; it holds about 5,450 numbers. | See below. |

### 6.3 Serials
- About 4,060 numbers are 15 digits and pass the check-digit test; 2 are 15 digits and fail; about 190 are 14 or 16 digits; about 1,200 are alphanumeric maker serials (laptops and similar), which are checked for uniqueness only.
- Failing and wrongly sized numbers go to `serial_holds`. A 14-digit number is probably an IMEI without its check digit, and a 16-digit number an IMEI with a two-digit software version; for both, the check digit can be computed from the first 14 digits. The system will show this as a proposed correction. It is used only if the client agrees (question 5 in section 12).
- 2 numbers appear twice in the file. The first is loaded; the repeat is held and reported (R28).
- Of the 321 rows with serials, 143 have fewer numbers than quantity, 50 have more and 128 match. Numbers beyond the quantity are held and reported.

### 6.4 Units with no serial, and serials with no site
Two gaps are larger than the BRD suggests.

1. **Quantity without serial (open point 5).** About 83 phone, laptop and TV rows (by their category text) have no serials at all, covering roughly 1,300 units. These units are real stock and must be counted.
2. **Serials without a site.** The file gives quantities per site, but the serial cell does not say which site each number belongs to.

Proposal for both: for each site and item, create the number of units in the quantity column as placeholder units (identity like `PENDING-000123`, flagged `serial_pending`) in that site's `SELLABLE` location, so stock quantities match the old package. Known serials are loaded as real units in the `UNALLOCATED` location, which does not count as stock. The first time a staff member scans a serial, at a sale, a count or a transfer, the system binds it to one placeholder at that site and removes the placeholder. Serial coverage grows through normal work, and counts per site stay correct from day one. The cost is that the first counts will find placeholders; the report will show how many remain. This needs the client's agreement (questions 2 and 3 in section 12).

### 6.5 Performance
Rows are loaded in batches of a few hundred inside transactions. The target is under 5 minutes for the whole file on the test server (section 10).

## 7. Printed documents

Both are generated as A4 PDFs from the server, using the client's letterhead and logo (due from the client by 28 November), through a BullMQ job so the screen stays responsive. Layouts follow ZD_document_formats.pdf.

**Stock transfer note** (goes with the van): note number, date, from, to, vehicle number, driver; for each line serial number, model, quantity, serial or IMEI of every unit, a "received" column and remarks; dispatched by, checked by, received by (name, sign, store stamp); the footer line telling the receiving store to scan every unit before signing. Every serial is printed as a Code 128 barcode so the store can scan the sheet (Mr. Qureshi's request). Accessories show quantity and "Not serial-tracked". The note number comes from the transfer's `note_no`, unique per company.

**Service centre dispatch note** (goes with a faulty unit): service centre name and address, brand, note number, date, sent-from site; for each line model, serial or IMEI, fault reported, job sheet or RMA number and purchase date; sent by, "Service and Returns", and the centre's acknowledgement (name, sign, stamp); the footer asking for the replacement to be sent to the Central Store quoting the note number.

The formats contain a few things the BRD text does not mention: a driver field, a "checked by" signature and a "received" column on the transfer note, and a brand and "sent from" field on the service note. We will include them as in the formats unless the client says otherwise (question 8 in section 12).

## 8. Full table list and relationships

| Group | Tables |
|---|---|
| Tenant, sites, people | `companies`, `sites`, `locations`, `staff`, `staff_sites` |
| Master data | `brands` (with `doa_days`), `suppliers`, `items` |
| Units | `units`, `unit_identifiers`, `serial_holds` |
| Ledger | `movements`, `stock_balances` |
| Receiving | `purchase_orders`, `po_lines`, `receipts`, `receipt_lines`, `serial_list_rows` |
| Transfers | `transfers`, `transfer_lines` |
| Counts | `counts`, `count_lines` |
| Service | `service_dispatches`, `service_dispatch_lines` |
| Loading | `load_runs`, `load_staging`, `load_report_rows` |

```mermaid
erDiagram
  companies ||--o{ sites : has
  companies ||--o{ staff : employs
  companies ||--o{ items : owns
  companies ||--o{ suppliers : has
  brands ||--o{ items : makes
  sites ||--o{ locations : holds
  staff }o--o{ sites : "works at (staff_sites)"
  items ||--o{ units : "serial-tracked"
  units ||--o{ unit_identifiers : "IMEI / serial"
  locations ||--o{ units : "is in"
  items ||--o{ movements : moves
  locations ||--o{ movements : "at"
  units ||--o{ movements : "by unit"
  staff ||--o{ movements : "made by"
  movements ||--o| movements : "reversed by"
  locations ||--o{ stock_balances : balance
  items ||--o{ stock_balances : balance
  suppliers ||--o{ purchase_orders : supplies
  sites ||--o{ purchase_orders : "delivered to"
  purchase_orders ||--o{ po_lines : has
  items ||--o{ po_lines : ordered
  sites ||--o{ receipts : "received at"
  receipts ||--o{ receipt_lines : has
  po_lines ||--o{ receipt_lines : "received against"
  units ||--o{ receipt_lines : "scanned"
  sites ||--o{ transfers : "sends"
  sites ||--o{ transfers : "receives"
  transfers ||--o{ transfer_lines : has
  items ||--o{ transfer_lines : carries
  units ||--o{ transfer_lines : "unit sent"
  sites ||--o{ counts : "counted at"
  counts ||--o{ count_lines : has
  items ||--o{ count_lines : counted
  locations ||--o{ service_dispatches : "service centre"
  service_dispatches ||--o{ service_dispatch_lines : has
  units ||--o{ service_dispatch_lines : "sent for repair"
```

Every table also has `company_id`, `created_at` and, where editable, a `version` column for optimistic locking. Movements, receipts, count approvals and load report rows are insert-only.

## 9. How the fixed API addresses map to the design

| Address | What it does in this design |
|---|---|
| `POST /api/v1/auth/login` | Checks the password hash, returns a token with company, role and sites. |
| `GET /api/v1/products?search=` | Searches `items` by model, and `unit_identifiers` by scanned serial or last five digits. Always company-scoped. |
| `GET /api/v1/stock?productId=` | Reads `stock_balances` for every site, with the in-transit quantity shown separately. |
| `POST /api/v1/receipts` | Receives against a PO line, with scanned serials where tracked. Refuses over-receipt and duplicate serials. |
| `POST /api/v1/transfers` | Dispatch: writes the out and in-transit legs. |
| `POST /api/v1/transfers/{id}/receive` | Writes the in-transit and destination legs for what arrived; refuses a second receive. |
| `POST /api/v1/counts`, `POST /api/v1/counts/{id}/approve` | Submits blind count lines; approval creates the adjustments, with the role rules in 5.3. |
| `GET /api/v1/health` | Reports app, database and Redis status without company data. |

## 10. Measurable targets (proposed, to be agreed with Mr. Tandon)

| Requirement in the BRD | Proposed target | How we will measure |
|---|---|---|
| Item lookup should feel instant ("not more than a second") | 95% of lookups show results in 1 second or less, measured at the store computer; server part 300 ms or less | Timing script on a throttled browser and the test server |
| Scanning a serial brings up the unit at once | 95% of scans show the unit in 1 second or less | Same script, with 1,000 scans |
| Change at one site is seen at another without refresh | 5 seconds or less in 95% of cases | Two browsers, timed |
| Old machines (4 GB, 1366 x 768) | Main screens usable at 1366 x 768; first load 300 KB of JavaScript or less, compressed | Build report and a test on a low-memory machine |
| Up to 120 users at once | No errors and the lookup target still met with 120 simulated users | Load test |
| Fifty simultaneous attempts on one unit | Exactly one succeeds, 49 get a clean "not available" message | Automated test in the pull-request pipeline |
| Loading the file takes minutes | 2,148 rows loaded in 5 minutes or less; the second load changes nothing | Timed run on the test server |
| Data can be restored | Daily backup; after a loss, restore to within 24 hours of data and within 2 hours of work, demonstrated once | Restore drill to a fresh database |
| Passwords not readable; access enforced on server | Passwords stored as Argon2 or bcrypt hashes; every endpoint tested with the wrong role and the wrong company | Automated tests; security scan result |
| One-page guide is enough | Five ordinary tasks done by a new user with only the guide | Short trial with a team member not on the screen |

## 11. Risks

| Risk | Effect | What we do |
|---|---|---|
| The serial cell has no site and many units have no serial | Unit-level stock is wrong at first | Placeholder approach (6.4); the client agrees; row report shows what remains |
| Dirty export (spellings, blank categories, negatives) | Wrong items or wrong tracking type | Alias tables, review list, client sign-off on the dry run before loading |
| Open points still unanswered | Rework in screens or rules | Design isolates them (3.8); list them in the Friday note |
| Prisma cannot express triggers, checks or row-level security | Rules missing from the database | Hand-written SQL migrations in the repository, tested in the pipeline |
| Two stores claiming the last unit | Double sale | Atomic conditional updates and idempotency keys (3.7) |
| Tenant leak | Serious, and fails acceptance test 1 | Four layers (2.2) and an automated cross-company test on every endpoint |
| Hosting on Render and slow old computers | Lookups feel slow | Indexes, small responses, caching in Redis, measured targets in section 10 |
| Short timeline (25 December) | Late or partial delivery | The movement ledger and receiving come first; "could have" items such as store-to-store (R22) last |
| One change allowed in the week of 9 December | Scope growth | Reply within two working days with impact, effort and risk |

## 12. Assumptions and questions for the client

Assumptions: staff emails are unique across the installation; one time zone and currency; the export is the final file; every store scanner types the number and then Enter.

Questions (the BRD says answers become part of the requirements):

1. Open points 1 to 4 and 6 (televisions, store-to-store, demo limit, how a sale reaches the system, replacement purchase date). What was decided?
2. Open point 5: may units with no serial be loaded as placeholders (6.4)?
3. Serials have no site in the file. May known serials be held as unallocated and bound to a site the first time they are scanned?
4. What does "1" or "Y" in the DEMO column mean, and at which site is that demo unit?
5. May a 14-digit or 16-digit number be corrected by computing the check digit, with each correction shown in the report?
6. Who confirms the brand and distributor alias tables, and the category of rows with a blank category?
7. How should negative quantities be treated (load as 0 as proposed)?
8. Should the printed notes keep the driver, "checked by" and "received" fields shown in ZD_document_formats.pdf?

## 13. Review and approval

| | Name | Date | Signature / decision |
|---|---|---|---|
| Author | ANIK DATTA | 8 DECEMBER 2026 | Submitted for review |
| Reviewed by (team lead) | | | |
| Approved by | | | |
