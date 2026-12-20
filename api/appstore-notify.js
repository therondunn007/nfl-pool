// DISABLED (v3.4, Theron Dec 20, 2026): the instant buyer push
// duplicated the App Store's own poll notification, so this
// endpoint no longer sends anything. The admin phone's poll
// (every minute open, ~15-min background job) is the ONE buyer
// buzz and opens the inbox directly. Pairing is kept:
// link-buyer-alerts.html + appStoreAdmin/current/notifyUid are
// untouched, so instant alerts can be re-enabled later by
// restoring the send logic. Old app versions still calling
// this get a harmless no-op instead of a duplicate buzz.
module.exports = async (req, res) => {
  if (req.method !== 'POST')
    return res.status(405).json({ error: 'POST only' });
  return res.status(200).json({ sent: 0,
    reason: 'instant alerts disabled; store poll notifies' });
};
