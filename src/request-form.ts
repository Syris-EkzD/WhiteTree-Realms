import type { Realm } from './registry.js';
import { eligibleEditions, eligibleRealms, requestEditions, validateRequest, type Edition } from './request-policy.js';

function option(value: string, label: string): HTMLOptionElement {
  const node = document.createElement('option');
  node.value = value;
  node.textContent = label;
  return node;
}

// A deployment must explicitly configure the qualified HTTPS submission origin.
export function renderRequestForm(host: HTMLElement, entries: readonly Realm[], supported: readonly Edition[] = requestEditions, apiOrigin: string | null = null) {
  host.replaceChildren();
  let endpoint: string | null = null;
  if (apiOrigin) {
    try {
      const url = new URL(apiOrigin);
      if (url.protocol === 'https:' && url.origin === apiOrigin) endpoint = url.origin + '/requests';
    } catch { /* Unavailable until valid deployment configuration. */ }
  }
  const worlds = eligibleRealms(entries, supported);
  const note = document.createElement('p');
  note.textContent = worlds.length
    ? endpoint ? 'Request access from the administrator.' : 'Online access requests are not available yet. Contact the administrator to join.'
    : 'No worlds are currently accepting access requests.';
  host.append(note);
  if (!worlds.length) return;

  const form = document.createElement('form');
  let currentEdition: Edition | null = null;
  let sending = false;
  const world = document.createElement('select');
  world.id = 'request-world';
  world.append(...worlds.map((realm) => option(realm.id, realm.name)));
  const worldLabel = document.createElement('label');
  worldLabel.htmlFor = world.id;
  worldLabel.textContent = 'World';
  const editions = document.createElement('div');
  const usernameLabel = document.createElement('label');
  usernameLabel.htmlFor = 'request-username';
  const username = document.createElement('input');
  username.id = 'request-username';
  username.autocomplete = 'off';
  username.required = true;
  username.disabled = !endpoint;
  const reasonLabel = document.createElement('label');
  reasonLabel.htmlFor = 'request-reason';
  reasonLabel.textContent = 'Reason for joining (optional)';
  const reason = document.createElement('textarea');
  reason.id = 'request-reason';
  reason.maxLength = 240;
  reason.disabled = !endpoint;
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.disabled = !endpoint;
  submit.textContent = endpoint ? 'Request access' : 'Requests unavailable';
  note.setAttribute('role', 'status');

  function setEdition(edition: Edition) {
    currentEdition = edition;
    username.value = '';
    usernameLabel.textContent = edition === 'Java' ? 'Minecraft username' : 'Xbox gamertag';
    if (edition === 'Java') username.maxLength = 16;
    else username.removeAttribute('maxlength');
  }

  function changeWorld() {
    const realm = worlds.find((entry) => entry.id === world.value);
    if (!realm) return;
    const allowed = eligibleEditions(realm, supported);
    editions.replaceChildren();
    reason.value = '';
    const first = allowed[0];
    if (!first) return;
    if (allowed.length === 1) {
      const fixed = document.createElement('p');
      fixed.textContent = 'Edition: ' + first;
      editions.append(fixed);
    } else {
      const label = document.createElement('label');
      label.htmlFor = 'request-edition';
      label.textContent = 'Edition';
      const selector = document.createElement('select');
      selector.id = label.htmlFor;
      selector.append(...allowed.map((edition) => option(edition, edition)));
      selector.addEventListener('change', () => {
        const selected = allowed.find((edition) => edition === selector.value);
        if (selected) setEdition(selected);
      });
      editions.append(label, selector);
    }
    setEdition(first);
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!endpoint || !currentEdition || sending) return;
    let request;
    try {
      request = validateRequest({realmId:world.value,edition:currentEdition,username:username.value,reason:reason.value},entries);
    } catch { note.textContent = 'Check your username and request details.'; return; }
    sending = true;
    const controls = Array.from(form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement>('input,select,textarea,button'));
    for (const control of controls) control.disabled = true;
    note.textContent = 'Submitting…';
    try {
      const response = await fetch(endpoint, {
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(request),
        credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(12000),
      });
      if (response.status === 202 && (await response.json()).status === 'received') {
        note.textContent = 'Request received or already recorded. Await administrator review; access is not yet granted.';
        username.value = ''; reason.value = '';
      } else if (response.status === 429) note.textContent = 'Too many requests. Try again later.';
      else note.textContent = 'Request could not be confirmed. Contact the administrator.';
    } catch { note.textContent = 'Request could not be confirmed. The service may be unavailable.'; }
    finally {
      sending = false;
      for (const control of controls) control.disabled = false;
    }
  });
  world.addEventListener('change', changeWorld);
  form.append(worldLabel, world, editions, usernameLabel, username, reasonLabel, reason, submit);
  host.append(form);
  changeWorld();
}
