import { renderRequestForm } from './request-form.js';
import { realms, discordInvite, monitoringAddress, showsConnectionDetails, type Realm } from './registry.js';
import { checkRealm, initialRealmStatus, summarize, safeLink, type Status } from './status.js';
const worlds = realms.filter((r) => r.visible);
const cards = document.querySelector<HTMLDivElement>('#cards')!;
const refresh = document.querySelector<HTMLButtonElement>('#refresh')!;
const states = new Map<string, Status>();
function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text?: string,
  className?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function fact(parent: HTMLElement, label: string, value: string) {
  const item = el('div');
  item.append(el('dt', label), el('dd', value));
  parent.append(item);
}
function link(label: string, url: string) {
  const a = el('a', label);
  a.href = url;
  return a;
}
function renderCard(r: Realm, s: Status) {
  const card = el('article', undefined, 'card');
  const top = el('div', undefined, 'card-top');
  const title = el('div', undefined, 'card-title');
  const badge = el('span', s.state[0]!.toUpperCase() + s.state.slice(1), 'status');
  badge.dataset.state = s.state;
  title.append(el('h3', r.name), badge);
  top.append(el('p', 'MINECRAFT WORLD', 'eyebrow'), title);
  card.append(top);
  const body = el('div', undefined, 'card-body');
  const facts = el('dl', undefined, 'facts');
  fact(facts, 'Edition', r.editions.join(' & ') || 'To be confirmed');
  fact(facts, 'Version', s.version || (r.version ? `${r.version} (last recorded)` : 'To be confirmed'));
  fact(
    facts,
    'Players (Java query)',
    s.players === null ? '—' : s.max === null ? String(s.players) : `${s.players} / ${s.max}`,
  );
  fact(facts, 'Access', 'Whitelist only (intended)');
  if (r.modpack) fact(facts, 'Modpack', r.modpack);
  body.append(facts);
  const join = el('div', undefined, 'join-details');
  join.append(el('h4', 'Joining instructions'));
  if (!showsConnectionDetails(r)) {
    join.append(el('p', 'Connection details are not listed. Ask the administrator through Discord.'));
  } else {
    if (r.editions.includes('Java')) {
      const p = el('p', 'Java: ');
      p.append(
        r.javaAddress
          ? el('code', r.javaAddress)
          : document.createTextNode('Address pending confirmation.'),
      );
      join.append(p);
    }
    if (r.editions.includes('Bedrock')) {
      const p = el('p', 'Bedrock: ');
      const url = safeLink(r.bedrockJoinUrl, ['wdn.gg']);
      p.append(
        url
          ? link('Open join instructions', url)
          : document.createTextNode('Join link pending confirmation.'),
      );
      join.append(p);
    }
    if (!r.editions.length) join.append(el('p', 'Edition and connection details pending confirmation.'));
  }
  join.append(el('p', 'Ask the administrator to whitelist your account before joining.'));
  body.append(join);
  const note = el(
    'p',
    s.note + (s.checkedAt !== null ? ` Checked ${new Date(s.checkedAt).toLocaleString()}.` : ''),
    'card-note',
  );
  body.append(note);
  card.append(body);
  return card;
}
function render() {
  cards.replaceChildren(
    ...worlds.map((r) => renderCard(r, states.get(r.id) ?? initialRealmStatus(r))),
  );
  const summary = summarize([...states.values()]);
  document.querySelector('#world-count')!.textContent = String(worlds.length);
  document.querySelector('#online-count')!.textContent = summary.online;
  document.querySelector('#player-count')!.textContent = summary.players;
}
refresh.hidden = !worlds.some((r) => monitoringAddress(r) !== null);
async function update() {
  if (refresh.disabled) return;
  const lastRefresh = Date.now();
  refresh.disabled = true;
  refresh.textContent = 'Checking…';
  for (const r of worlds) states.set(r.id, initialRealmStatus(r));
  render();
  for (const r of worlds) {
    if (!monitoringAddress(r)) continue;
    states.set(r.id, await checkRealm(r));
    render();
  }
  refresh.textContent = 'Refresh on cooldown';
  setTimeout(
    () => {
      refresh.disabled = false;
      refresh.textContent = '↻ Refresh status';
    },
    Math.max(0, 60_000 - (Date.now() - lastRefresh)),
  );
}
const invite = safeLink(discordInvite, ['discord.gg', 'discord.com']);
const discord = document.querySelector('#discord')!;
if (invite) discord.append(link('Join our Discord', invite));
else discord.textContent = 'Discord invite pending confirmation.';
refresh.addEventListener('click', () => void update());
renderRequestForm(document.querySelector<HTMLElement>('#whitelist-request')!, realms);
void update();
