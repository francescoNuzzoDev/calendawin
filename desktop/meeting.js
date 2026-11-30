// Video-call links found in calendar events. Only well-known meeting hosts over https are
// accepted: these links come from invitations, so anything else is never opened.
const MEETING_HOSTS = [
  /^meet\.google\.com$/,
  /^([a-z0-9-]+\.)?zoom\.us$/,
  /^teams\.microsoft\.com$/,
  /^teams\.live\.com$/,
];

function isMeetingUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && MEETING_HOSTS.some((re) => re.test(u.hostname.toLowerCase()));
  } catch {
    return false;
  }
}

/** First meeting link among the given values (explicit fields first, then free text). */
function findMeetingUrl(...values) {
  for (const v of values) {
    if (!v) continue;
    const str = String(v);
    if (isMeetingUrl(str.trim())) return str.trim();
    for (const m of str.matchAll(/https:\/\/[^\s"'<>\\]+/g)) {
      const url = m[0].replace(/[).,;]+$/, '');
      if (isMeetingUrl(url)) return url;
    }
  }
  return null;
}

/** Short label for the join button. */
function meetingProvider(url) {
  const host = new URL(url).hostname;
  if (host === 'meet.google.com') return 'Meet';
  if (host.endsWith('zoom.us')) return 'Zoom';
  return 'Teams';
}

module.exports = { isMeetingUrl, findMeetingUrl, meetingProvider };
