// Sri Lanka uses UTC+05:30 year-round; the database counterpart uses Asia/Colombo.
const COLOMBO_OFFSET_MINUTES = 5 * 60 + 30;

function getColomboDate(timestamp = new Date()) {
  const date = timestamp instanceof Date ? timestamp : new Date(timestamp);
  if (Number.isNaN(date.getTime())) throw new RangeError('Invalid timestamp.');
  return new Date(date.getTime() + COLOMBO_OFFSET_MINUTES * 60 * 1000);
}

function formatUtcDate(date) {
  return [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, '0'),
    String(date.getUTCDate()).padStart(2, '0'),
  ].join('-');
}

function dateAtColomboHour(dateString, hour) {
  const [year, month, day] = dateString.split('-').map(Number);
  return new Date(
    Date.UTC(year, month - 1, day, hour)
    - COLOMBO_OFFSET_MINUTES * 60 * 1000
  ).toISOString();
}

export function addCalendarDays(dateString, amount) {
  const [year, month, day] = dateString.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + amount);
  return formatUtcDate(date);
}

export function getCurrentBusinessDate(timestamp = new Date()) {
  const colomboDate = getColomboDate(timestamp);
  if (colomboDate.getUTCHours() < 15) colomboDate.setUTCDate(colomboDate.getUTCDate() - 1);
  return formatUtcDate(colomboDate);
}

export function getBusinessDate(timestamp) {
  const colomboDate = getColomboDate(timestamp);
  if (colomboDate.getUTCHours() < 3) colomboDate.setUTCDate(colomboDate.getUTCDate() - 1);
  return formatUtcDate(colomboDate);
}

export function isDuringBusinessHours(timestamp) {
  const hour = getColomboDate(timestamp).getUTCHours();
  return hour >= 15 || hour < 3;
}

export function isWithinBusinessDayRange(timestamp, fromDate, toDate) {
  if (!isDuringBusinessHours(timestamp)) return false;
  const businessDate = getBusinessDate(timestamp);
  return businessDate >= fromDate && businessDate <= toDate;
}

export function getBusinessDayTimestampRange(fromDate, toDate = fromDate) {
  return {
    startIso: dateAtColomboHour(fromDate, 15),
    endExclusiveIso: dateAtColomboHour(addCalendarDays(toDate, 1), 3),
  };
}
