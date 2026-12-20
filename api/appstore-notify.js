// Instant closed-app buyer alert for Shiloh Valley Farm's App Store.
// Buyer form writes appStoreMessages/<id>, then calls this with the id.
// We verify the message in the DB (never trust caller text), send ONE
// FCM push to the paired admin phone only (appStoreAdmin/current/
// notifyUid -> pushTokens/<uid>), and stamp notifiedAt so replays
// cannot re-buzz. Polling in the store app is the fallback.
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
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  try {
    const id = String((req.body || {}).messageId || '');
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(id))
      return res.status(400).json({ error: 'messageId required' });
    const db = getApp().database();
    const snap = await db.ref('appStoreMessages/' + id).get();
    if (!snap.exists()) return res.status(404).json({ error: 'no such message' });
    const m = snap.val() || {};
    if (m.notifiedAt) return res.status(200).json({ sent: 0, reason: 'already notified' });
    if (!m.createdAt || Date.now() - m.createdAt > 60 * 60 * 1000)
      return res.status(200).json({ sent: 0, reason: 'message too old' });
    const pairSnap = await db.ref('appStoreAdmin/current/notifyUid/uid').get();
    const notifyUid = pairSnap.exists() ? pairSnap.val() : null;
    if (!notifyUid)
      return res.status(200).json({ sent: 0, reason: 'admin phone not paired for instant alerts' });
    const t = await db.ref('pushTokens/' + notifyUid).get();
    const byToken = new Map();
    if (t.exists()) {
      const v = t.val();
      if (typeof v === 'string') byToken.set(v, null);
      else if (v && typeof v === 'object')
        for (const k of Object.keys(v)) { const x = v[k];
          if (typeof x === 'string') byToken.set(x, k);
          else if (x && typeof x.token === 'string') byToken.set(x.token, k); }
    }
    const tokens = [...byToken.keys()];
    if (!tokens.length)
      return res.status(200).json({ sent: 0, reason: 'no push token on paired phone' });
    const appName = String(m.app || 'an app').slice(0, 80);
    const who = String(m.cashAppName || 'A buyer').slice(0, 80);
    const price = '$' + Number(m.priceUsd || 0).toFixed(2);
    const r = await admin.messaging().sendEachForMulticast({ tokens,
      data: { title: '💬 Buyer message · Shiloh Valley Farm\'s App Store',
        body: who + ' paid ' + price + ' for ' + appName +
          ' — open the App Store, Buyer inbox, send their code',
        url: 'https://nfl-pool-wine.vercel.app/link-buyer-alerts.html',
        tag: 'appstore-buyer-' + id, urgent: '1' } });
    const dead = [];
    r.responses.forEach((resp, i) => {
      const code = resp.error && resp.error.code;
      if ((code === 'messaging/registration-token-not-registered' ||
           code === 'messaging/invalid-registration-token') && byToken.get(tokens[i]))
        dead.push(db.ref('pushTokens/' + notifyUid + '/' + byToken.get(tokens[i])).remove().catch(() => {}));
    });
    await Promise.all(dead);
    if (r.successCount > 0)
      await db.ref('appStoreMessages/' + id + '/notifiedAt').set(Date.now());
    const firstErr = (r.responses.find(x => x.error) || {}).error;
    return res.status(200).json({ sent: r.successCount, failed: r.failureCount,
      ...(firstErr ? { reason: firstErr.code || 'send error' } : {}) });
  } catch (e) {
    return res.status(500).json({ error: 'notify failed: ' + ((e && (e.code || e.message)) || 'unknown') });
  }
};
