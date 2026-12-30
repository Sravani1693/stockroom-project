# Decision log
| # | Decision | Why |
|---|---|---|
| D1 | Product identity = brand + category + model + RAM/storage + colour + MRP | Same accessory name appears at different MRPs and quantities; merging would lose stock. |
| D2 | Exact-identity duplicates after cleaning (48 rows): first row loaded, later rows SKIPPED with reason | Cannot tell if quantities should be added. QUESTION for IQ. |
| D3 | Negative quantity -> 0, stated in report | R11: stock never below zero. |
| D4 | IMEI: 15 digits + Luhn. 16 digits accepted only if first 15 pass. 14-digit, failing, repeated and surplus serials are HELD in the report, not dropped | Rule 3. |
| D5 | Qty without serial -> placeholder units `PH-...` (open point 5) | Quantity must still be stock. QUESTION for IQ. |
| D6 | File does not give a site per serial: serials placed in order CS, HZ, AM... flagged `siteGuessed` | Fixed by first stock-take. QUESTION. |
| D7 | DEMO "1"/"Y" with no site: one demo unit at first site with stock; "1 at HZ" honoured | Rule 4: demo not sellable. QUESTION. |
| D8 | Blank category inferred from model text and serials, stated in report | About 163 rows. |
| D9 | Re-load safety: ledger idempotency key `OPEN:<product>:<site>` / `OPEN:<serial>`, createMany skipDuplicates | R40 / acceptance 7. |
| D10 | Company id on every table; auth/company-from-login comes with the login task | R3 / A.2. |
| D11 | A PO line may be received in multiple partial deliveries; each delivery updates received quantity and leaves open quantity = ordered minus received. Reject any delivery that would make received quantity exceed ordered quantity, including concurrent receipts. | BRD R15 says part delivery is normal; R16 says over-receipt is not allowed. |
| D12 | Each received serial-tracked unit must include its primary serial; mobile units may include a second IMEI. Reject serials already recorded for the company. | BRD R17 (serial capture; dual-SIM has two IMEIs) and R28 (a serial cannot be received twice). |
| D13 | Live updates use one Socket.io room per company (`co:{companyId}`), not one per item as in the design document, and are sent directly by the API rather than through Redis. | The stock screen lists totals for up to 100 items at once, and staging runs one API instance without Redis. Add the Redis adapter before running more than one instance. |
