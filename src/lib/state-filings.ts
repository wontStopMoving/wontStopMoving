// The import runs directly under Node and shares this matching logic with the server.
// Keep the entity suffix: the same trade name can belong to both an LLC and an Inc.
export const legalNameKey = (name: string) =>
  name.toUpperCase().replace(/[.,'’]/g, '').replace(/\s+/g, ' ').trim();

/** Accept the date formats used by the Iowa CSV and both Virginia datasets. */
export function filingDate(value: string): string {
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  const iso = us
    ? `${us[3]}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}`
    : value.replace(/ 00:00:00$/, '');
  if (!/^[12]\d{3}-\d\d-\d\d$/.test(iso)) return '';
  const timestamp = Date.parse(iso);
  return timestamp <= Date.now() && new Date(timestamp).toISOString().slice(0, 10) === iso ? iso : '';
}

export type IowaFilings = {
  importedAt: string;
  dates: Record<string, { name: string; formed: string }>;
};
