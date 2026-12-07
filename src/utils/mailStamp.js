// One consistent stamp for every mail surface: same day shows the time,
// otherwise the date (with time on request in the message viewer), and the
// year joins in once the mail is older than this year.
export function mailStamp(timestamp, { withTime = false } = {}) {
  if (!timestamp) return '';
  const d = new Date(timestamp);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const sameYear = d.getFullYear() === now.getFullYear();
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (sameDay) return time;
  const day = d.getDate();
  const month = d.toLocaleDateString([], { month: 'short' });
  if (sameYear) return withTime ? `${day} ${month}, ${time}` : `${day} ${month}`;
  const year = d.getFullYear();
  return withTime ? `${day} ${month} ${year}, ${time}` : `${day} ${month} ${year}`;
}
