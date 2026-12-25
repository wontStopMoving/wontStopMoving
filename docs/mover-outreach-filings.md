# Formation dates in Mover outreach prospects

Open **Admin → Site Audit → Mover outreach prospects** and choose a state. The default order uses the date a carrier was added to FMCSA. A formation date comes from a separate state record. Confirm the company’s identity in the linked registry before contacting anyone. A missing registry website means the federal listing lacks a website. A saved audit may still show one.

| Location | What staff can do |
| --- | --- |
| CO, CT, DC, NY, OR, PA, TX | Select **Check state filing**. The site saves the result with the mover’s existing registry information. |
| VA | Use the same button to check Virginia’s historical [LLC](https://data.virginia.gov/dataset/cdb25eb3-b177-42c6-97e9-be2b170fd778) and [corporation](https://data.virginia.gov/dataset/3c73d9b4-a544-4cd5-a25f-f522d32815f1) tables. Verify current information in [Virginia CIS](https://cis.scc.virginia.gov/EntitySearch/Index). |
| IA | Dates appear automatically. **Newest state formations first** sorts the entire filtered list before pagination. The import date shows when the match ran. |
| All 50 states, D.C. and Puerto Rico | A link goes to the jurisdiction’s registry or business services portal. Some require a manual search. |

Virginia and Iowa require a unique legal name match, including the entity suffix. A DBA alone is insufficient. The site omits foreign registrations, unknown dates and future dates. The absence of a match says nothing about whether a company exists. No messages are sent by these lookups.

## Iowa refresh

The existing Registry import workflow reads the [Iowa Secretary of State’s monthly active business list](https://data.iowa.gov/catalog/dataset/554) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)) after a census refresh. It matches the state file to Iowa household-goods carriers. Only the DOT number, normalized legal name, domestic effective date and import timestamp go to the private file `registry/v1/import/filings/IA.json.gz`. The runner discards the raw files.

To rebuild only this file, run **Registry import** on main with **Refresh only Iowa formation dates using the existing census** checked. Leave **Import now** unchecked. Check the job’s match count and the date on the Iowa list. A missing or unreadable index, or one at least 45 days old, falls back to FMCSA order. After a failed download, review the source and job log before retrying. A failed download or extraction leaves the prior file intact.

If dates are attributed to the wrong companies, revert the release through a pull request and verify the previous admin page. The older app ignores the index. No change to access rules, contacts, or customer data is needed.
