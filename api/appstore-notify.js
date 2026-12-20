// Native instant buyer buzz (v3.5, Theron Dec 20, 2026).
//
// The store is registered in Firebase as an Android app
// (com.therondunn007.appstore), so the admin phone holds a real
// FCM token at appStoreAdmin/fcmToken and this endpoint sends
// ONE high-priority data push straight to it. Tap opens the
// Buyer inbox directly — no pairing page (that was the annoying
// duplicate Theron had us kill in v3.4), and the store's own
// poll/job dedupes against the push, so there is never a
// second buzz for the same message.
//
// Flow: buyer app POSTs {messageId} right after writing the
// message. We verify the message in Firebase, claim it by
// stamping notifiedAt (transaction, so replays/races send
// once), build the text server-side from the verified message,
// and send to the admin token only. No token / send failure:
// the claim is released and the admin phone's poll fallback
// still buzzes. Dead token: pruned so counts stay honest.
const admin = require('firebase-admin');
let app = null;
function getApp() {
  if (app) return app;
  const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
  app = admin.initializeApp({ credential: admin.credential.cert(sa),
    databaseURL: 'https://spades-multiplayer-65d6c-default-rtdb.firebaseio.com' });
  return app;
}
module.exports = async (req, res) => {
  if (req.method !== 'POST')
    return res.status(405).json({ error: 'POST only' });
  try {
    const messageId = String((req.body || {}).messageId || '');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(messageId))
      return res.status(400).json({ error: 'messageId required' });
    const db = getApp().database();
    const msgRef = db.ref('appStoreMessages/' + messageId);
    const snap = await msgRef.get();
    if (!snap.exists())
      return res.status(404).json({ error: 'no such message' });
    const msg = snap.val() || {};
    if (msg.status !== 'new')
      return res.status(200).json({ sent: 0, reason: 'not new' });

    // Claim exactly once: notifiedAt is the replay guard.
    const claim = Date.now();
    const tx = await msgRef.child('notifiedAt').transaction(
      cur => (cur == null ? claim : undefined));
    if (!tx.committed)
      return res.status(200).json({ sent: 0, reason: 'already notified' });
    const release = async () => {
      try {
        await msgRef.child('notifiedAt').transaction(
          cur => (cur === claim ? null : undefined));
      } catch (e) { /* poll fallback still covers it */ }
    };

    const tokSnap = await db.ref('appStoreAdmin/fcmToken/token').get();
    const token = tokSnap.exists() ? String(tokSnap.val() || '') : '';
    if (!token) {
      await release();
      return res.status(200).json({ sent: 0,
        reason: 'admin phone not registered for native push', tokenPresent: false });
    }

    const appName = String(msg.app || 'an app').slice(0, 80);
    const who = String(msg.cashAppName || 'A buyer').slice(0, 80);
    const price = Number(msg.priceUsd);
    const priceText = Number.isFinite(price)
      ? '$' + price.toFixed(2) : '';
    // Data-only on purpose (same lesson as pool-notify): a
    // notification payload would be auto-displayed by FCM AND
    // shown again by BuyerPushService. Title/body ride in
    // data; the service shows the single notification and
    // tap opens the inbox. High priority so it buzzes with
    // the store closed / phone dozing.
    try {
      await admin.messaging().send({
        token,
        data: {
          title: '💬 Buyer message: ' + appName,
          body: who + ' paid ' + priceText + ' for ' + appName +
            ' — tap to open your inbox',
          messageId,
          openInbox: '1',
        },
        android: {
          priority: 'high',
          ttl: 60 * 60 * 1000,
          collapseKey: 'buyer-' + messageId,
        },
      });
    } catch (e) {
      const code = e && e.code;
      if (code === 'messaging/registration-token-not-registered' ||
          code === 'messaging/invalid-registration-token') {
        // Token is dead (reinstall/new phone): prune it; the
        // admin phone re-registers on next open.
        try { await db.ref('appStoreAdmin/fcmToken').remove(); }
        catch (e2) { /* ignore */ }
      }
      await release();
      return res.status(200).json({ sent: 0,
        reason: code || 'send failed' });
    }
    return res.status(200).json({ sent: 1, tokenPresent: true });
  } catch (e) {
    return res.status(500).json({ error: 'notify failed: ' +
      ((e && (e.code || e.message)) || 'unknown') });
  }
};
