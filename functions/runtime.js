const { applicationDefault, getApps, initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const campaignDatabase = 'ai-studio-firebaseadmincon-ff83be65-8bc2-4103-b245-cdff9f69ca85';
const authFields = 'localId,email,emailVerified,disabled,createdAt,passwordUpdatedAt,version,providerUserInfo(providerId)';

function runtime() {
  const credentials = applicationDefault();
  const projectId = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT;
  if (!projectId) throw Error('A Firebase project ID is required.');
  const app = getApps()[0] ?? initializeApp({ projectId, credential: credentials });

  async function googleRequest(url, options = {}) {
    const token = await credentials.getAccessToken();
    return fetch(url, {
      ...options,
      signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${token.access_token}`, ...options.headers }
    });
  }

  async function lookupUser(uid) {
    const endpoint = new URL(`https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/accounts:lookup`);
    endpoint.searchParams.set('fields', `users(${authFields})`);
    const response = await googleRequest(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ localId: [uid] })
    });
    if (!response.ok) throw Error('Firebase account lookup failed.');
    const { users } = await response.json();
    return users?.find(user => user.localId === uid) ?? null;
  }

  async function* listUsers() {
    const endpoint = new URL(`https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/accounts:batchGet`);
    endpoint.searchParams.set('fields', `nextPageToken,users(${authFields})`);
    endpoint.searchParams.set('maxResults', '500');
    let next;
    do {
      if (next) endpoint.searchParams.set('nextPageToken', next);
      const response = await googleRequest(endpoint);
      if (!response.ok) throw Error(`Firebase Auth list failed (HTTP ${response.status}).`);
      const { users = [], nextPageToken } = await response.json();
      yield* users;
      next = nextPageToken;
    } while (next);
  }

  async function readSecret(secretName) {
    const url = `https://secretmanager.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/secrets/${encodeURIComponent(secretName)}/versions/latest:access`;
    const response = await googleRequest(url);
    if (!response.ok) throw Error('Campaign secret is unavailable.');
    const { payload } = await response.json();
    return Buffer.from(payload.data, 'base64').toString('utf8').trim();
  }

  return { projectId, db: getFirestore(app, campaignDatabase), lookupUser, listUsers, readSecret };
}

module.exports = { runtime, campaignDatabase };
