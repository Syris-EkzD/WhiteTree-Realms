// Dependency-injected orchestration; no live provider implementation or credentials.
export function createWorkflow({store, validate, mail, membership, ownerRecipient, adminOrigin}) {
  if (!ownerRecipient || typeof mail?.send !== 'function' ||
      typeof membership?.hasMember !== 'function' || typeof membership?.addMember !== 'function')
    throw new Error('All private adapters and fixed recipient are required.');
  return {
    async submit(input) {
      const request = validate(input);
      const created = store.submit(request);
      if (created.result !== 'created') return created.result;
      const link = new URL('/requests/' + created.id, adminOrigin).href;
      let accepted = false;
      try {
        accepted = await mail.send({
          to: ownerRecipient,
          subject: 'WhiteTree Realms — whitelist request',
          text: 'World: ' + request.realmId + '\nEdition: ' + request.edition +
            '\nUsername: ' + request.username + '\nReason: ' + request.reason +
            '\nReview privately: ' + link,
        }) === true;
      } catch { /* Durable request remains available for private review. */ }
      store.recordNotification(created.id, accepted ? 'sent' : 'failed');
      return 'created';
    },
    async approve(id) {
      const request = store.claim(id);
      if (!request) return 'unavailable';
      let outcome = 'failed';
      try {
        const existing = await membership.hasMember(request);
        if (existing === true) outcome = 'applied';
        else if (existing === false) {
          outcome = 'uncertain';
          try { await membership.addMember(request); } catch { /* Verify actual membership below. */ }
          if (await membership.hasMember(request) === true) outcome = 'applied';
        }
      } catch { /* Preserve failed-before-mutation or uncertain-after-mutation. */ }
      if (!store.finish(id, outcome)) throw new Error('Claim state changed.');
      return outcome;
    },
    reject(id) { return store.reject(id) ? 'rejected' : 'unavailable'; },
    async reconcile(id) {
      const row = store.get(id);
      if (!row || row.state !== 'uncertain') return 'unavailable';
      const request = validate({realmId: row.realm_id, edition: row.edition, username: row.username, reason: row.reason});
      let confirmed = false;
      try { confirmed = await membership.hasMember(request) === true; } catch { /* Remain uncertain. */ }
      return confirmed && store.confirmUncertain(id) ? 'applied' : 'uncertain';
    },
  };
}
