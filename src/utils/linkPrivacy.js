// Link tracking: marketing mail decorates links with identifiers so the sender
// can tie a click to a person. Known tracking parameters are removed before a
// link is opened, and links that go through a click-tracking service are flagged.
// Unknown parameters are never touched - some are needed for the link to work.

const TRACKING_PARAMS = new Set([
  'fbclid', 'gclid', 'gclsrc', 'dclid', 'gbraid', 'wbraid', 'msclkid', 'yclid', 'twclid',
  'ttclid', 'li_fat_id', 'igshid', 'mc_eid', 'mc_cid', '_hsenc', '_hsmi', '__hstc',
  '__hssc', '__hsfp', 'hsctatracking', 'mkt_tok', 'vero_id', 'vero_conv', 'oly_enc_id',
  'oly_anon_id', 's_cid', 'sc_cid', '_ga', '_gl', 'ref_src', 'wickedid', 'rb_clickid'
]);
const TRACKING_PREFIXES = /^(utm_|pk_|mtm_|hsa_|stm_)/i;

const CLICK_TRACKER_HOSTS = [
  /(^|\.)list-manage\.com$/i,
  /(^|\.)sendgrid\.net$/i,
  /(^|\.)mandrillapp\.com$/i,
  /(^|\.)mailchimp\.com$/i,
  /(^|\.)createsend\.com$/i,
  /(^|\.)hubspotlinks\.com$/i,
  /(^|\.)hs-sites\.com$/i,
  /(^|\.)exacttarget\.com$/i,
  /(^|\.)sailthru\.com$/i,
  /(^|\.)customeriomail\.com$/i,
  /^(click|clicks|track|tracking|trk|links?|ablink)\./i
];

export function stripTrackingParams(value) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return { url: value, removed: [], tracked: false };
  }
  if (!/^https?:$/.test(parsed.protocol)) return { url: value, removed: [], tracked: false };

  const removed = [];
  for (const name of [...parsed.searchParams.keys()]) {
    if (TRACKING_PARAMS.has(name.toLowerCase()) || TRACKING_PREFIXES.test(name)) {
      removed.push(name);
      parsed.searchParams.delete(name);
    }
  }
  return {
    url: removed.length ? parsed.toString() : value,
    removed: [...new Set(removed)],
    tracked: CLICK_TRACKER_HOSTS.some((pattern) => pattern.test(parsed.hostname))
  };
}
