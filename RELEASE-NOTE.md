# StockRoom Release 1.0: release note

Zenmark Digital stock control system. Status as of 31 December 2026.

## Included

- Sign-in with hashed passwords (Central Store and Viewer roles)
- Product search and stock by location
- Purchase order receiving, including part deliveries; over-receipt is refused
- Stock transfers and counts with approval (API only, no screens)
- Loading of the client stock file with a row-by-row report (switched off on staging)
- Live refresh of the stock screen

## Known limitations

- No demo unit or faulty unit / service centre workflows
- No distributor serial list matching, serial search or unit history
- No printed transfer or service centre notes
- Serial-tracked units do not change site when transferred
- Only two of the six roles in the BRD; no site-based permissions
- New purchase orders cannot be created from the website
- Staging contains demo data only
