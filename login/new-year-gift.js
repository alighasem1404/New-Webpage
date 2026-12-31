let endpoint;

export async function trackNewYearGift(auth, action, flowId, attemptId = null) {
  if (!auth.currentUser || (action !== 'google' && !/^[a-f0-9]{32}$/.test(flowId))) return null;

  let timer;
  try {
    endpoint ??= import('https://www.gstatic.com/firebasejs/11.10.0/firebase-functions.js')
      .then(sdk => sdk.httpsCallable(sdk.getFunctions(auth.app), 'newYearGiftSignup', { timeout: 2500 }))
      .catch(error => {
        endpoint = null;
        throw error;
      });
    const request = endpoint.then(send => send({ action, flowId: flowId ?? null, attemptId }));
    const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(null), 3000); });
    const response = await Promise.race([request, timeout]);
    return response?.data ?? null;
  } catch {
    // The gift service must not prevent registration or sign-in.
    return null;
  } finally {
    clearTimeout(timer);
  }
}
