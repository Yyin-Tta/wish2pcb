const { query = '排针 2.54mm 1x2P 直插', limit = 5, offset = 0 } = __CLI__.args ?? {};
if (typeof query !== 'string' || !query.trim()) throw new Error('query must be a non-empty string');
if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error('limit must be an integer from 1 to 20');
// Results come a page at a time; the library lists user-contributed parts, which carry no datasheet, before real ones.
if (!Number.isInteger(offset) || offset < 0) throw new Error('offset must be a non-negative integer');

const groups = await eda.lib_Device.batchSearchDevices({
  queries: [{ wd: query.trim(), limit, offset }],
});
return (groups ?? []).map(group => ({
  query: group.wd,
  total: group.total,
  devices: (group.devices ?? []).map(device => ({
    uuid: device.uuid,
    displayTitle: device.displayTitle ?? device.title ?? null,
    attributes: device.attributes ?? {},
    symbol: device.symbol ? { displayTitle: device.symbol.displayTitle ?? null } : null,
    footprint: device.footprint ? { displayTitle: device.footprint.displayTitle ?? null } : null,
  })),
}));
