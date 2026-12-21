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
    const { board:pool, fromUid, message, type } = req.body || {};
    if (!pool || !fromUid) return res.status(400).json({ error: 'pool and fromUid required' });
    const db = getApp().database();
    const snap = await db.ref('nbaSquares/' + pool).get();
    if (!snap.exists()) return res.status(404).json({ error: 'no such board' });
    const data = snap.val();
    const adminSnap = await db.ref('horseraceAdmin/current/uid').get();
    const globalAdminUid = adminSnap.exists() ? adminSnap.val() : null;
    const isAdmin = data.meta && (data.meta.adminUid === fromUid || globalAdminUid === fromUid);
    /* Approval flow (super-obvious, Dec 19): targeted, bypasses the
       board's notify-off setup state, server-built text only.
       board-request: creator -> global admin. board-approved/denied:
       admin -> creator. Exactly one recipient each. */
    const approval = ['board-request','board-approved','board-denied'].includes(type);
    let approvalTo = null;
    if (type === 'board-request') {
      if (!(data.meta && data.meta.status === 'pending' && data.meta.requestedBy === fromUid))
        return res.status(403).json({ error: 'only the requesting creator' });
      approvalTo = globalAdminUid;
    } else if (type === 'board-approved' || type === 'board-denied') {
      if (!isAdmin) return res.status(403).json({ error: 'only admin notifies' });
      approvalTo = data.meta && data.meta.requestedBy;
    }
    if (approval && !approvalTo)
      return res.status(200).json({ sent: 0, reason: 'no recipient' });
    // A player who just put their name on the card may announce that one
    // event; the server builds the text from their verified player row.
    const joined = type === 'player-joined' && data.players && data.players[fromUid]
      && typeof data.players[fromUid].name === 'string' && data.players[fromUid].name;
    if (!approval && !isAdmin && !joined)
      return res.status(403).json({ error: 'only admin notifies' });
    const isTest = type === 'test' && isAdmin;
    // Admin push start toggle: meta.notifyEnabled === false means the card
    // is still being set up — send nothing. Missing (older pools) = on.
    // An explicit admin test push still sends, so setup can be verified.
    if (!approval && !isTest && data.meta && data.meta.notifyEnabled === false)
      return res.status(200).json({ sent: 0, reason: 'notifications off' });
    const who = String((data.meta && data.meta.requestedByName) || 'Somebody').slice(0, 30);
    const bodyText = type === 'board-request'
      ? '🔔 ' + who + ' asked to start an NBA Squares board — tap to approve or deny'
      : type === 'race-approved' ? '✅ Your NBA Squares board was approved — the board is open'
      : type === 'race-denied' ? '✕ Your NBA Squares board request was denied'
      : joined && !isAdmin
      ? String(data.players[fromUid].name).slice(0, 30) + ' put their name on the card'
      : String(message || 'Pool updated').slice(0, 80);
    const url = 'https://nfl-pool-wine.vercel.app/?game=nba&board=' + pool;
    const watcherUids = approval ? [approvalTo] : Object.keys(data.watchers || {});
    // token -> [uid, childKey|null] so dead tokens can be pruned.
    const byToken = new Map();
    for (const uid of watcherUids) {
      if (uid === fromUid && !isTest) continue;
      const t = await db.ref('pushTokens/' + uid).get();
      if (!t.exists()) continue;
      const v = t.val();
      if (typeof v === 'string') byToken.set(v, [uid, null]);
      else if (v && typeof v === 'object')
        for (const k of Object.keys(v)) { const x = v[k];
          if (typeof x === 'string') byToken.set(x, [uid, k]);
          else if (x && typeof x.token === 'string') byToken.set(x.token, [uid, k]); }
    }
    const tokens = [...byToken.keys()];
    if (!tokens.length)
      return res.status(200).json({ sent: 0, failed: 0, reason: 'no phones registered',
        watchers: watcherUids.length, tokens: 0 });
    // Data-only on purpose: a notification payload is auto-displayed by
    // FCM in the background AND shown again by firebase-messaging-sw.js,
    // which buzzed players twice for one event. Title/body ride in data;
    // the service worker shows the single notification.
    const r = await admin.messaging().sendEachForMulticast({ tokens,
      data: { title: (approval ? '🏀 Board approval needed' : '🏀 ' + (data.meta.title || 'NBA Squares')) + " · Horserace's Boards",
        body: bodyText, pool, url,
        tag: approval ? 'nba-approval-' + pool : 'nba-' + pool,
        ...(approval ? { urgent: '1' } : {}) } });
    // Prune tokens FCM says are dead so counts stay honest.
    const dead = [];
    r.responses.forEach((resp, i) => {
      const code = resp.error && resp.error.code;
      if (code === 'messaging/registration-token-not-registered' ||
          code === 'messaging/invalid-registration-token') {
        const [uid, key] = byToken.get(tokens[i]) || [];
        if (uid) dead.push(db.ref('pushTokens/' + uid + (key ? '/' + key : '')).remove().catch(() => {}));
      }
    });
    await Promise.all(dead);
    const firstErr = (r.responses.find(x => x.error) || {}).error;
    return res.status(200).json({ sent: r.successCount, failed: r.failureCount,
      watchers: watcherUids.length, tokens: tokens.length,
      ...(firstErr ? { reason: firstErr.code || 'send error' } : {}) });
  } catch (e) {
    return res.status(500).json({ error: 'notify failed: ' + ((e && (e.code || e.message)) || 'unknown') });
  }
};
