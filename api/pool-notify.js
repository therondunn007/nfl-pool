// Push pool-update notifications to watchers (FIREBASE_SERVICE_ACCOUNT env).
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
    const { pool, fromUid, message } = req.body || {};
    if (!pool || !fromUid) return res.status(400).json({ error: 'pool and fromUid required' });
    const db = getApp().database();
    const snap = await db.ref('nflPools/' + pool).get();
    if (!snap.exists()) return res.status(404).json({ error: 'no such pool' });
    const data = snap.val();
    if (!data.meta || data.meta.adminUid !== fromUid)
      return res.status(403).json({ error: 'only admin notifies' });
    const url = 'https://nfl-pool-wine.vercel.app/?pool=' + pool;
    const tokens = [];
    for (const uid of Object.keys(data.watchers || {})) {
      if (uid === fromUid) continue;
      const t = await db.ref('pushTokens/' + uid).get();
      if (!t.exists()) continue;
      const v = t.val();
      if (typeof v === 'string') tokens.push(v);
      else if (v && typeof v === 'object')
        for (const k of Object.keys(v)) { const x = v[k];
          if (typeof x === 'string') tokens.push(x);
          else if (x && typeof x.token === 'string') tokens.push(x.token); }
    }
    if (!tokens.length) return res.status(200).json({ sent: 0, reason: 'no tokens' });
    const r = await admin.messaging().sendEachForMulticast({ tokens,
      notification: { title: '🏈 ' + (data.meta.week || 'NFL Pool') + ' updated',
        body: String(message || 'Pool updated').slice(0, 80) + ' — tap to see the grid.' },
      data: { pool, url, tag: 'nfl-pool-' + pool },
      webpush: { fcm_options: { link: url } } });
    return res.status(200).json({ sent: r.successCount, failed: r.failureCount });
  } catch (e) { return res.status(500).json({ error: 'notify failed' }); }
};
