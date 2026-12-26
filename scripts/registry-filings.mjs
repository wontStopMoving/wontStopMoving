import { filingDate, legalNameKey } from '../src/lib/state-filings.ts';

// Keep the original field names, including Colorado's spelling of jurisdiction.
// Select only public business fields. No contact details or mover names are sent
// to a state service. A filing repeated for multiple officers is one entity.
const sources = {
  IA: {
    fields: ['legal_name', 'corp_number', 'effective_date', 'corporation_type'],
    eligible: r => /\bDOMESTIC\b/i.test(r.corporation_type),
  },
  AK: {
    fields: ['legalname', 'entitynumber', 'akformeddate', 'homestate', 'homecountry', 'corptype', 'status'],
    eligible: r => r.homestate === 'ALASKA' && r.homecountry === 'UNITED STATES' && r.status === 'Good Standing'
      && ['Business Corporation', 'Limited Liability Company', 'Limited Partnership', 'Limited Liability Partnership'].includes(r.corptype),
  },
  CO: {
    portal: 'data.colorado.gov/resource/4ykn-tg5h', minimum: 10000,
    fields: ['entityname', 'entityid', 'entityformdate', 'jurisdictonofformation', 'entitystatus'],
    eligible: r => ['CO', 'Colorado'].includes(r.jurisdictonofformation) && r.entitystatus === 'Good Standing',
  },
  CT: {
    portal: 'data.ct.gov/resource/n7gp-d28j', minimum: 4000,
    fields: ['name', 'id', 'date_registration', 'citizenship', 'status'],
    eligible: r => r.citizenship === 'Domestic' && r.status === 'Active',
  },
  NY: {
    portal: 'data.ny.gov/resource/n9v6-gdp6', minimum: 12000,
    fields: ['current_entity_name', 'dos_id', 'initial_dos_filing_date', 'jurisdiction', 'entity_type'],
    eligible: r => r.jurisdiction === 'New York' && r.entity_type?.startsWith('DOMESTIC '),
  },
  OR: {
    portal: 'data.oregon.gov/resource/tckn-sxa6', minimum: 2500, group: true,
    fields: ['business_name', 'registry_number', 'registry_date', 'jurisdiction', 'entity_type'],
    eligible: r => r.jurisdiction === 'OR' && r.entity_type?.startsWith('DOMESTIC '),
  },
  PA: {
    portal: 'data.pa.gov/resource/xvd7-5r2c', minimum: 9000, group: true,
    fields: ['business_name', 'filing_number', 'creationdate', 'typeofbusinessregistration'],
    eligible: r => r.typeofbusinessregistration?.startsWith('Domestic '),
  },
};

export function filingFields(state) {
  if (!Object.hasOwn(sources, state)) throw new Error('Unsupported filing state.');
  return sources[state].fields;
}

// Keep the transfer bounded without uploading a list of prospects. Companies
// with unrelated legal names still have the existing individual lookup.
const keywords = ['MOV', 'RELOCAT', 'VANLINE', 'VAN LINE', 'STORAGE', 'TRANSFER', 'HAUL', 'LABOR', 'PIANO', 'TWO MEN', 'MEN AND'];
const limit = 50000;
export async function publicFilings(state, request = fetch) {
  const fields = filingFields(state);
  const { portal, minimum, group } = sources[state];
  if (!portal) throw new Error('A local state CSV is required.');
  const params = new URLSearchParams({
    $select: fields.join(','),
    $where: keywords.map(term => `upper(${fields[0]}) like '%${term}%'`).join(' OR '),
    $limit: String(limit),
  });
  if (group) params.set('$group', fields.join(','));
  const response = await request(`https://${portal}.json?${params}`, {
    redirect: 'error', signal: AbortSignal.timeout(180000),
  });
  if (!response.ok) throw new Error(`${state} filing download returned ${response.status}.`);
  const rows = await response.json();
  // The APIs omit individual null fields. Reject truncated exports and schema
  // changes rather than replacing the last known good index.
  if (!Array.isArray(rows) || rows.length < minimum || rows.length >= limit ||
      fields.some(field => !rows.some(row => typeof row[field] === 'string'))) {
    throw new Error(`Unexpected ${state} filing data. Check row count and columns.`);
  }
  return rows;
}

export async function matchFilings(state, movers, rows) {
  const [nameField, idField, dateField] = filingFields(state);
  const byName = new Map();
  for (const mover of movers) {
    const key = legalNameKey(mover.legal_name || '');
    const dot = String(Number(mover.dot_number));
    if (key.length < 3 || !/^[1-9]\d{0,8}$/.test(dot) || mover.phy_state !== state) continue;
    if (byName.has(key) && byName.get(key) !== dot) byName.set(key, null);
    else byName.set(key, dot);
  }
  const dates = {}, seen = new Set();
  for await (const row of rows) {
    const name = legalNameKey(row[nameField] || '');
    const dot = byName.get(name);
    if (!dot) continue;
    if (seen.has(dot)) { delete dates[dot]; continue; }
    seen.add(dot);
    const day = row[dateField]?.trim().replace(/T\d\d:\d\d:\d\d(?:\.\d+)?$/, '');
    // Connecticut and Pennsylvania use sentinel dates for unknown filings.
    const formed = filingDate(day || '');
    if (formed && formed !== '1753-01-01' && row[idField]?.trim() && sources[state].eligible(row)) {
      dates[dot] = { name, formed };
    }
  }
  if (!Object.keys(dates).length) throw new Error(`No ${state} matches. Keeping the previous index.`);
  return dates;
}
