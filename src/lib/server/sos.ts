import { filingDate, legalNameKey } from '../state-filings';
import { sodaHeaders } from './soda-token';

/**
 * Secretary of State (business registry) lookups through public data APIs.
 * Other jurisdictions link to the state's search page.
 */
export type SosRecord = { state: string; name: string; status: string; active: boolean | null; entityType: string; formed: string; agent: string; agentAddress: string; id: string; source: string; url: string | null };

const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const day = (v: unknown) => s(v).slice(0, 10);
const esc = (v: string) => v.replace(/'/g, "''").toUpperCase();

async function soda<T>(host: string, id: string, where: string, limit = 5, projection?: string): Promise<T[]> {
  const qs = new URLSearchParams({ $where: where, $limit: String(limit) });
  if (projection) {
    qs.set('$select', projection);
    qs.set('$group', projection);
  }
  const res = await fetch(`https://${host}/resource/${id}.json?${qs}`, { signal: AbortSignal.timeout(15_000), headers: sodaHeaders() });
  if (!res.ok) throw new Error(`${host} answered ${res.status}`);
  return res.json() as Promise<T[]>;
}

/** Strips punctuation and entity suffixes so "ACME MOVING, INC." matches "Acme Moving Inc". */
export const nameKey = (n: string) => n.toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\b(INC|LLC|L L C|CORP|CORPORATION|CO|COMPANY|LTD|LP|LLP|PC|PLLC)\b/g, ' ').replace(/\s+/g, ' ').trim();

// A filing may place a comma before its entity suffix. Search a shorter prefix
// and compare normalized full names before showing a date in the outreach list.
const filingPrefix = (name: string) => esc(name.replace(/[\s,-]+(?:L L C|LLC|INC|CORP|CORPORATION|LTD|LLP|LP|PC|PLLC)$/i, '').trim());
const PA_SOURCE = 'Pennsylvania Department of State';
const DC_SOURCE = 'D.C. Department of Licensing and Consumer Protection';
const DC_CORPORATIONS = 'https://maps2.dcgis.dc.gov/dcgis/rest/services/DCGIS_DATA/Business_Licensing_and_Grants_WebMercator/FeatureServer/0/query';

async function dcFilings(name: string): Promise<SosRecord[]> {
  const params = new URLSearchParams({
    where: `UPPER(BUSINESS_NAME) LIKE '${filingPrefix(name)}%'`,
    outFields: 'FILE_NUMBER,BUSINESS_NAME,SUFFIX,LOCALE,ENTITY_STATUS,MODELTYPE,EFFECTIVE_DATE',
    returnGeometry: 'false', resultRecordCount: '12', f: 'json',
  });
  const response = await fetch(`${DC_CORPORATIONS}?${params}`, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`D.C. business registry answered ${response.status}`);
  const data = await response.json() as { features?: { attributes: Record<string, unknown> }[] };
  if (!Array.isArray(data.features)) throw new Error('D.C. business registry returned no records field');
  return data.features.map(({ attributes: r }) => {
    const status = s(r.ENTITY_STATUS);
    const date = typeof r.EFFECTIVE_DATE === 'number' ? new Date(r.EFFECTIVE_DATE) : null;
    return {
      state: 'DC', name: [s(r.BUSINESS_NAME), s(r.SUFFIX)].filter(Boolean).join(' '), status,
      active: status ? /^active\b/i.test(status) : null, entityType: s(r.MODELTYPE),
      formed: s(r.LOCALE) === 'Domestic' && date && Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : '',
      agent: '', agentAddress: '', id: s(r.FILE_NUMBER), source: DC_SOURCE,
      url: 'https://catalog.data.gov/dataset/corporate-registration',
    };
  });
}

// The SCC's two open data snapshots use different date formats. They are
// historical and cannot establish whether a company is currently active.
const VA_TABLES = [
  { id: '6d55efe1-1784-414a-a38e-ce1f6b4be5fe', type: 'LLC', dataset: 'cdb25eb3-b177-42c6-97e9-be2b170fd778' },
  { id: '9d79f14f-86cd-4ce2-b2da-2df005958e0d', type: 'Corporation', dataset: '3c73d9b4-a544-4cd5-a25f-f522d32815f1' },
];

async function virginiaFilings(name: string): Promise<SosRecord[]> {
  const terms = nameKey(name).slice(0, 100);
  if (terms.length < 3) return [];
  const limit = 25;
  const groups = await Promise.all(VA_TABLES.map(async table => {
    const params = new URLSearchParams({
      resource_id: table.id, fields: 'EntityID,Name,IncorpDate,IncorpState',
      q: JSON.stringify({ Name: terms }), limit: String(limit), include_total: 'false',
    });
    const response = await fetch(`https://data.virginia.gov/api/3/action/datastore_search?${params}`, {
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`Virginia business registry answered ${response.status}`);
    const body = await response.json() as { success?: boolean; result?: { records?: Record<string, unknown>[] } };
    const rows = body.result?.records;
    if (!body.success || !Array.isArray(rows)) throw new Error('Virginia business registry returned no records field');
    // Never select a unique match from an incomplete result set.
    if (rows.length >= limit) return null;
    return rows.filter(row => legalNameKey(s(row.Name)) === legalNameKey(name)).map(row => ({
      state: 'VA', name: s(row.Name), id: s(row.EntityID), entityType: table.type,
      formed: s(row.IncorpState) === 'VA' && s(row.EntityID) ? filingDate(s(row.IncorpDate)) : '',
      active: null, status: '', agent: '', agentAddress: '',
      source: 'Virginia State Corporation Commission (historical)', url: `https://data.virginia.gov/dataset/${table.dataset}`,
    }));
  }));
  return groups.some(rows => !rows) ? [] : groups.flatMap(rows => rows ?? []);
}

const ADAPTERS: Record<string, (name: string) => Promise<SosRecord[]>> = {
  CO: async name => (await soda<Record<string, string>>('data.colorado.gov', '4ykn-tg5h', `upper(entityname) like '${esc(name)}%'`)).map(r => ({
    state: 'CO', name: s(r.entityname), status: s(r.entitystatus), active: /good standing|exists/i.test(s(r.entitystatus)), entityType: s(r.entitytype), formed: day(r.entityformdate),
    agent: [r.agentfirstname, r.agentmiddlename, r.agentlastname, r.agentorganizationname].map(s).filter(Boolean).join(' '), agentAddress: [r.agentprincipaladdress1, r.agentprincipalcity, r.agentprincipalstate, r.agentprincipalzipcode].map(s).filter(Boolean).join(', '),
    id: s(r.entityid), source: 'Colorado Secretary of State (open data)', url: null,
  })),
  NY: async name => (await soda<Record<string, string>>('data.ny.gov', 'n9v6-gdp6', `upper(current_entity_name) like '${esc(name)}%'`)).map(r => ({
    state: 'NY', name: s(r.current_entity_name), status: 'Active', active: true, entityType: s(r.entity_type), formed: day(r.initial_dos_filing_date),
    agent: s(r.dos_process_name), agentAddress: [r.dos_process_address_1, r.dos_process_city, r.dos_process_state, r.dos_process_zip].map(s).filter(Boolean).join(', '),
    id: s(r.dos_id), source: 'New York Department of State: active corporations (open data)', url: null,
  })),
  OR: async name => {
    const rows = await soda<Record<string, any>>('data.oregon.gov', 'tckn-sxa6', `upper(business_name) like '${esc(name)}%'`, 20);
    const byReg = new Map<string, Record<string, any>[]>();
    for (const r of rows) byReg.set(s(r.registry_number), [...(byReg.get(s(r.registry_number)) || []), r]);
    return [...byReg.entries()].map(([id, rs]) => {
      const agent = rs.find(r => r.associated_name_type === 'REGISTERED AGENT');
      return {
        state: 'OR', name: s(rs[0].business_name), status: 'Active', active: true, entityType: s(rs[0].entity_type), formed: day(rs[0].registry_date),
        agent: agent ? [agent.first_name, agent.middle_name, agent.last_name, agent.entity_of_record_name].map(s).filter(Boolean).join(' ') : '',
        agentAddress: agent ? [agent.address, agent.city, agent.state, agent.zip].map(s).filter(Boolean).join(', ') : '',
        id, source: 'Oregon Secretary of State: active businesses (open data)', url: rs[0].business_details?.url || null,
      };
    });
  },
  CT: async name => {
    const rows = await soda<Record<string, string>>('data.ct.gov', 'n7gp-d28j', `upper(name) like '${esc(name)}%'`);
    return Promise.all(rows.map(async r => {
      const agents = await soda<Record<string, string>>('data.ct.gov', 'qh2m-n44y', `business_key='${s(r.id).replace(/'/g, '')}'`, 1).catch(() => []);
      return {
        state: 'CT', name: s(r.name), status: s(r.status), active: /active/i.test(s(r.status)), entityType: s((r as any).business_type), formed: day(r.date_registration).startsWith('0001') ? '' : day(r.date_registration),
        agent: s(agents[0]?.name__c), agentAddress: s(agents[0]?.business_address), id: s(r.accountnumber), source: 'Connecticut Business Registry (open data)', url: null,
      };
    }));
  },
  TX: async name => (await soda<Record<string, string>>('data.texas.gov', '9cir-efmm', `upper(taxpayer_name) like '${esc(name)}%'`)).map(r => ({
    state: 'TX', name: s(r.taxpayer_name), status: r.right_to_transact_business_code === 'A' ? 'Active (right to transact business)' : `Not active (${s(r.right_to_transact_business_code) || 'unknown'})`,
    active: r.right_to_transact_business_code === 'A', entityType: s(r.taxpayer_organizational_type), formed: day(r.sos_charter_date),
    agent: '', agentAddress: '', id: s(r.secretary_of_state_sos_or_coa_file_number) || s(r.taxpayer_number), source: 'Texas Comptroller: active franchise taxpayers (open data)', url: null,
  })),
  PA: async name => (await soda<Record<string, string>>('data.pa.gov', 'xvd7-5r2c', `upper(business_name) like '${filingPrefix(name)}%'`, 12,
    'business_name,filing_number,typeofbusinessregistration,creationdate')).map(r => ({
    state: 'PA', name: s(r.business_name), status: '', active: null, entityType: s(r.typeofbusinessregistration),
    formed: /^domestic\b/i.test(s(r.typeofbusinessregistration)) ? day(r.creationdate) : '',
    agent: '', agentAddress: '', id: s(r.filing_number), source: PA_SOURCE, url: 'https://data.pa.gov/d/xvd7-5r2c',
  })),
  DC: dcFilings,
  VA: virginiaFilings,
};

export const SOS_FREE_STATES = Object.keys(ADAPTERS);

/** Each state's own business search page, for states without free data. */
export const SOS_SEARCH: Record<string, string> = {
  CA: 'https://bizfileonline.sos.ca.gov/search/business', WA: 'https://ccfs.sos.wa.gov/#/BusinessSearch', FL: 'https://search.sunbiz.org/Inquiry/CorporationSearch/ByName',
  NY: 'https://apps.dos.ny.gov/publicInquiry/', TX: 'https://mycpa.cpa.state.tx.us/coa/', CO: 'https://www.coloradosos.gov/biz/BusinessEntityCriteriaExt.do',
  OR: 'https://sos.oregon.gov/business/Pages/find.aspx', CT: 'https://service.ct.gov/business/s/onlinebusinesssearch', GA: 'https://ecorp.sos.ga.gov/BusinessSearch',
  PA: 'https://file.dos.pa.gov/search/business', IL: 'https://apps.ilsos.gov/businessentitysearch/', NJ: 'https://www.njportal.com/DOR/BusinessNameSearch/',
  AZ: 'https://ecorp.azcc.gov/EntitySearch/Index', NV: 'https://esos.nv.gov/EntitySearch/OnlineEntitySearch', MA: 'https://corp.sec.state.ma.us/corpweb/corpsearch/CorpSearch.aspx',
  DC: 'https://dlcp.dc.gov/page/corporations',
  AK: 'https://www.commerce.alaska.gov/web/cbpl/Corporations/BusinessSearch.aspx',
  AL: 'https://www.sos.alabama.gov/government-records/business-entity-records',
  AR: 'https://www.sos.arkansas.gov/corps/search_all.php',
  DE: 'https://icis.corp.delaware.gov/ecorp/EntitySearch/NameSearch.aspx',
  HI: 'https://hbe.ehawaii.gov/documents/search.html',
  IA: 'https://sos.iowa.gov/search/business/search.aspx',
  ID: 'https://sosbiz.idaho.gov/search/business',
  IN: 'https://bsd.sos.in.gov/publicbusinesssearch',
  KS: 'https://www.sos.ks.gov/eforms/BusinessEntity/Search',
  KY: 'https://sosbes.sos.ky.gov/BusSearchNProfile/Search.aspx',
  LA: 'https://coraweb.sos.la.gov/CommercialSearch/CommercialSearch.aspx',
  MD: 'https://egov.maryland.gov/BusinessExpress/EntitySearch',
  ME: 'https://apps3.web.maine.gov/nei-sos-icrs/ICRS?MainPage=',
  MI: 'https://mibusinessregistry.lara.state.mi.us/search/business',
  MN: 'https://mblsportal.sos.mn.gov/Business/Search',
  MO: 'https://bsd.sos.mo.gov/BusinessEntity/BESearch.aspx',
  MS: 'https://business.sos.ms.gov/star/',
  MT: 'https://biz.sosmt.gov/search/business',
  NC: 'https://www.sosnc.gov/online_services/search/by_title/_business_registration',
  ND: 'https://firststop.sos.nd.gov/search/business',
  NE: 'https://sos.nebraska.gov/business-services/corporate-and-business',
  NH: 'https://quickstart.sos.nh.gov/online/BusinessInquire',
  NM: 'https://enterprise.sos.nm.gov/search/business',
  OH: 'https://businesssearch.ohiosos.gov/',
  OK: 'https://business.sos.ok.gov/corp/corpInquiryFind.aspx',
  PR: 'https://www.estado.pr.gov/en/services/services-corporations',
  RI: 'https://business.sos.ri.gov/CorpWeb/CorpSearch/CorpSearch.aspx',
  SC: 'https://businessfilings.sc.gov/BusinessFilingInhouse/Entity/Search',
  SD: 'https://sosenterprise.sd.gov/businessservices/business/filingsearch.aspx',
  TN: 'https://tncab.tnsos.gov/business-entity-search',
  UT: 'https://commerce.utah.gov/corporations/searches/',
  VA: 'https://cis.scc.virginia.gov/EntitySearch/Index',
  VT: 'https://bizfilings.vermont.gov/',
  WI: 'https://apps.dfi.wi.gov/apps/corpsearch/search.aspx',
  WV: 'https://apps.wv.gov/sos/businessentitysearch/',
  WY: 'https://wyobiz.wyo.gov/Business/filingSearch.aspx',
};
export const sosSearchUrl = (state: string) => SOS_SEARCH[state] || `https://www.google.com/search?q=${encodeURIComponent(`${state} secretary of state business entity search`)}`;

/** Best registry match for a company, or null if this state has no free data. */
export async function lookupSos(state: string, names: string[]): Promise<{ matches: SosRecord[]; best: SosRecord | null } | null> {
  const adapter = ADAPTERS[state];
  if (!adapter) return null;
  // Virginia's archive can include dissolved entities. Require one exact
  // legal-name match across both tables, never a DBA or fuzzy fallback.
  if (state === 'VA') {
    const records = names[0] ? await adapter(names[0]) : [];
    return records.length === 1 ? { matches: records, best: records[0] } : { matches: [], best: null };
  }
  const seen = new Set<string>(), matches: SosRecord[] = [];
  for (const n of names.filter(Boolean)) {
    const query = n.replace(/[^A-Za-z0-9 &'-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (query.length < 3) continue;
    for (const r of await adapter(query)) { const k = `${r.id}:${r.name}`; if (!seen.has(k)) { seen.add(k); matches.push(r); } }
  }
  const wanted = new Set(names.map(nameKey).filter(Boolean));
  const exact = matches.filter(m => wanted.has(nameKey(m.name)));
  const best = exact[0] || matches.find(m => m.active) || matches[0] || null;
  return { matches: [...exact, ...matches.filter(m => !wanted.has(nameKey(m.name)))].slice(0, 8), best };
}

export function matchedFormation(mover: { state: string; name: string; dba: string }, result?: { matches?: SosRecord[]; best?: SosRecord | null }) {
  const names = new Set([mover.name, mover.dba].map(nameKey).filter(Boolean));
  const candidates = [...(result?.matches || []), ...(result?.best ? [result.best] : [])];
  const exact = candidates.filter(record => record.state === mover.state &&
    (mover.state === 'VA' ? legalNameKey(mover.name) === legalNameKey(record.name) : names.has(nameKey(record.name))));
  const filings = new Map(exact.map(record => [`${record.id}:${record.formed}`, record]));
  const [record] = filings.values();
  if (filings.size !== 1 || !/^\d{4}-\d{2}-\d{2}$/.test(record?.formed || '')) return { formed: null, formationSource: null };
  return { formed: record.formed, formationSource: record.source || null };
}
