import type { Realm } from './registry.js';
import { eligibleEditions, eligibleRealms, requestEditions, type Edition } from './request-policy.js';

function option(value: string, label: string): HTMLOptionElement {
  const node = document.createElement('option');
  node.value = value;
  node.textContent = label;
  return node;
}

// Form preparation only: no public request transport exists at this milestone.
export function renderRequestForm(host: HTMLElement, entries: readonly Realm[], supported: readonly Edition[] = requestEditions) {
  host.replaceChildren();
  const worlds = eligibleRealms(entries, supported);
  const note = document.createElement('p');
  note.textContent = worlds.length
    ? 'Online access requests are not available yet. Contact the administrator to join.'
    : 'No worlds are currently accepting access requests.';
  host.append(note);
  if (!worlds.length) return;

  const form = document.createElement('form');
  form.addEventListener('submit', (event) => event.preventDefault());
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
  username.disabled = true;
  const reasonLabel = document.createElement('label');
  reasonLabel.htmlFor = 'request-reason';
  reasonLabel.textContent = 'Reason for joining (optional)';
  const reason = document.createElement('textarea');
  reason.id = 'request-reason';
  reason.maxLength = 240;
  reason.disabled = true;
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.disabled = true;
  submit.textContent = 'Requests unavailable';

  function setEdition(edition: Edition) {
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

  world.addEventListener('change', changeWorld);
  form.append(worldLabel, world, editions, usernameLabel, username, reasonLabel, reason, submit);
  host.append(form);
  changeWorld();
}
