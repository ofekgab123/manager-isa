/** Optional schedule fields of the integration API: pickupDate YYYY-MM-DD, timeFrom/timeTo HH:MM. */
export function invalidPickupSchedule({ pickupDate, timeFrom, timeTo } = {}) {
  const errors = [];
  if (pickupDate && !isRealDate(pickupDate)) errors.push('pickupDate (YYYY-MM-DD)');
  const isTime = (t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(t));
  if (timeFrom && !isTime(timeFrom)) errors.push('timeFrom (HH:MM)');
  if (timeTo && !isTime(timeTo)) errors.push('timeTo (HH:MM)');
  if (timeFrom && timeTo && isTime(timeFrom) && isTime(timeTo) && timeFrom >= timeTo) {
    errors.push('timeTo (must be after timeFrom)');
  }
  return errors;
}

function isRealDate(value) {
  const s = String(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
