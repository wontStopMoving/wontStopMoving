# Formation dates in Mover outreach prospects

In **Admin → Site Audit → Mover outreach prospects**, choose a state. The initial order is when FMCSA added the carrier. To find newer businesses, select **Newest state formations first** and **Only movers with matched formation dates**. Add **No website in mover registry** to focus on missing federal website listings. Saved audits can still contain a website. Verify the company and website before contacting anyone. The list sends no messages.

## Coverage

| Locations | What staff can do |
| --- | --- |
| [Alaska](https://www.commerce.alaska.gov/cbp/main/) and [Iowa](https://data.iowa.gov/catalog/dataset/554) | Filter and sort automatic matches from state downloads. Alaska includes eligible companies in good standing. Iowa publishes its active business list monthly under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). |
| [Colorado](https://data.colorado.gov/d/4ykn-tg5h), [Connecticut](https://data.ct.gov/d/n7gp-d28j), [New York](https://data.ny.gov/d/n9v6-gdp6), [Oregon](https://data.oregon.gov/d/tckn-sxa6) and [Pennsylvania](https://data.pa.gov/d/xvd7-5r2c) | Filter and sort automatic matches for moving-related legal names. Use **Check state filing** for other names. |
| D.C. and Texas | Use **Check state filing** for individual movers. |
| Virginia | Check historical [LLC](https://data.virginia.gov/dataset/cdb25eb3-b177-42c6-97e9-be2b170fd778) and [corporation](https://data.virginia.gov/dataset/3c73d9b4-a544-4cd5-a25f-f522d32815f1) tables on demand. Verify current details in [Virginia CIS](https://cis.scc.virginia.gov/EntitySearch/Index). |
| All 50 states, D.C. and Puerto Rico | Use the registry or agency link to verify current details or research a missing date. |

The filters and count use the automatic matches across the entire list before pagination. Individual checks are stored separately and only displayed for the current page. They do not change automatic rankings. Ties and unknown dates retain FMCSA order.

Automatic matching requires one domestic filing and one carrier with the same normalized legal name, including its entity suffix. The importer rejects ambiguous names, foreign registrations, known placeholder dates and invalid or future dates. Alaska excludes name reservations and trade names. The five open-data queries use general moving terms, so a DBA or an unrelated legal name can be missed. The state receives no prospect list. A name match alone cannot establish identity or current status.

## Refresh and recovery

The existing **Registry import** workflow refreshes filings after a census import. For a standalone run on main, check **Refresh only state formation dates using the existing census** and leave **Import now** unchecked. This skips the national census. No changes to access rules or credentials are needed.

- The job downloads Alaska and Iowa CSVs into temporary storage and discards them after processing. The other portals return only the legal name, company identifier, date and classification fields. Oregon and Pennsylvania group rows to collapse duplicate entries for different officers.
- Each private `registry/v1/import/filings/{ST}.json.gz` file contains the import timestamp and only the DOT number, normalized legal name and formation date for each match. Compare the per-state counts in the job log with the previous run. Check the source, date, filters and individual lookup in Site Audit.
- A failed state import leaves its previous file in place. The job attempts other states and reports failure. Check download size, column names, the minimum row count and the 50,000-row limit before retrying. A missing, unreadable or 45-day-old file falls back to FMCSA order. Other states keep their own files.
- If dates are attributed to the wrong business, stop using affected matches and revert the release through a pull request. The previous release still reads the Iowa format and ignores new state files. Verify the dashboard and anonymous access checks after rollback.
