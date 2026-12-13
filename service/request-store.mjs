import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

const TEN_MINUTES = 600_000;
const DAY = 86_400_000;
const TERMINAL_RETENTION = 30 * DAY;
const MAINTENANCE_INTERVAL = TEN_MINUTES;
const TERMINAL_STATES = "'rejected','applied','failed','expired'";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Internal persistence boundary only. No listener, mail transport, AMP client or credentials.
// Caller must authenticate the administrator before invoking decision methods.
export class RequestStore {
  constructor(path, validate, now = Date.now) {
    this.db = new DatabaseSync(path);
    this.validate = validate;
    this.now = now;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec([
        'PRAGMA busy_timeout = 5000;',
        'CREATE TABLE IF NOT EXISTS requests (',
        'id TEXT PRIMARY KEY,',
        'realm_id TEXT NOT NULL,',
        'edition TEXT NOT NULL,',
        'username TEXT NOT NULL,',
        'username_key TEXT NOT NULL,',
        'reason TEXT NOT NULL,',
        'created_at INTEGER NOT NULL,',
        'expires_at INTEGER NOT NULL,',
        'finished_at INTEGER,',
        "state TEXT NOT NULL CHECK (state IN ('pending','rejected','applying','applied','failed','uncertain','expired')),",
        "notification TEXT NOT NULL CHECK (notification IN ('pending','sent','failed'))",
        ');',
        'CREATE INDEX IF NOT EXISTS request_identity ON requests(realm_id, edition, username_key);',
        'CREATE INDEX IF NOT EXISTS request_created ON requests(created_at);',
      ].join('\n'));
      const columns = this.db.prepare('PRAGMA table_info(requests)').all();
      if (!columns.some(column => column.name === 'finished_at'))
        this.db.exec('ALTER TABLE requests ADD COLUMN finished_at INTEGER');
      this.db.exec(
        "CREATE INDEX IF NOT EXISTS request_retention ON requests(finished_at) " +
        "WHERE finished_at IS NOT NULL AND state IN (" + TERMINAL_STATES + ")"
      );
      // Legacy rows have no transition timestamp. Give them a conservative
      // 30-day grace period from migration rather than deleting history early.
      this.db.prepare(
        "UPDATE requests SET finished_at = ? WHERE finished_at IS NULL AND state IN (" + TERMINAL_STATES + ")"
      ).run(this.now());
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      this.db.close();
      throw error;
    }

    try {
      this.maintain();
    } catch (error) {
      this.db.close();
      throw error;
    }
    this.maintenanceTimer = setInterval(() => {
      try {
        this.maintain();
      } catch {
        process.emitWarning(
          'Whitelist request retention maintenance failed; it will retry on the next scheduled run.',
          {code:'WTR_REQUEST_RETENTION'},
        );
      }
    }, MAINTENANCE_INTERVAL);
    this.maintenanceTimer.unref();
  }

  transaction(work) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  get(id) {
    return this.db.prepare('SELECT * FROM requests WHERE id = ?').get(id);
  }

  expire(now) {
    return this.db.prepare(
      "UPDATE requests SET state = 'expired', finished_at = ? WHERE state = 'pending' AND expires_at <= ?"
    ).run(now,now).changes;
  }

  pruneTerminal(now = this.now()) {
    return this.db.prepare(
      "DELETE FROM requests WHERE state IN (" + TERMINAL_STATES + ") AND finished_at IS NOT NULL AND finished_at <= ?"
    ).run(now - TERMINAL_RETENTION).changes;
  }

  maintain(now = this.now()) {
    return this.transaction(() => {
      const expired = this.expire(now);
      const deleted = this.pruneTerminal(now);
      return {expired,deleted};
    });
  }

  submit(input) {
    const request = this.validate(input);
    return this.transaction(() => {
      const now = this.now();
      this.expire(now);
      this.pruneTerminal(now);
      const usernameKey = request.username.toLowerCase();
      const duplicate = this.db.prepare(
        "SELECT id FROM requests WHERE realm_id = ? AND edition = ? AND username_key = ? " +
        "AND state IN ('pending','applying','uncertain') LIMIT 1"
      ).get(request.realmId, request.edition, usernameKey);
      if (duplicate) return { result: 'duplicate' };
      const recent = this.db.prepare('SELECT COUNT(*) AS count FROM requests WHERE created_at > ?');
      if (recent.get(now - TEN_MINUTES).count >= 10 || recent.get(now - DAY).count >= 50)
        return { result: 'rate_limited' };
      const id = randomUUID();
      this.db.prepare(
        "INSERT INTO requests (id,realm_id,edition,username,username_key,reason,created_at,expires_at,state,notification) " +
        "VALUES (?,?,?,?,?,?,?,?,'pending','pending')"
      ).run(id, request.realmId, request.edition, request.username, usernameKey, request.reason, now, now + DAY);
      return { result: 'created', id };
    });
  }

  recordNotification(id, state) {
    if (state !== 'sent' && state !== 'failed') throw new Error('Invalid notification outcome.');
    return this.db.prepare("UPDATE requests SET notification = ? WHERE id = ? AND notification IN ('pending','failed')")
      .run(state, id).changes === 1;
  }

  claim(id) {
    return this.transaction(() => {
      const now = this.now();
      this.expire(now);
      this.pruneTerminal(now);
      const row = this.get(id);
      if (!row || row.state !== 'pending') return null;
      const request = this.validate({realmId:row.realm_id, edition:row.edition, username:row.username, reason:row.reason});
      const changed = this.db.prepare(
        "UPDATE requests SET state = 'applying', finished_at = NULL WHERE id = ? AND state = 'pending'"
      ).run(id).changes;
      return changed === 1 ? request : null;
    });
  }

  reject(id) {
    return this.transaction(() => {
      const now = this.now();
      this.expire(now);
      this.pruneTerminal(now);
      return this.db.prepare(
        "UPDATE requests SET state = 'rejected', finished_at = ? WHERE id = ? AND state = 'pending'"
      ).run(now,id).changes === 1;
    });
  }

  finish(id, state) {
    if (!['applied','failed','uncertain'].includes(state)) throw new Error('Invalid execution outcome.');
    const finishedAt = state === 'uncertain' ? null : this.now();
    return this.db.prepare(
      "UPDATE requests SET state = ?, finished_at = ? WHERE id = ? AND state = 'applying'"
    ).run(state,finishedAt,id).changes === 1;
  }

  recoverInterrupted() {
    return this.db.prepare(
      "UPDATE requests SET state = 'uncertain', finished_at = NULL WHERE state = 'applying'"
    ).run().changes;
  }

  listReviewable({before = null, limit = 100} = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new Error('Review page limit must be between 1 and 100.');
    if (before && (!Number.isSafeInteger(before.createdAt) ||
        typeof before.id !== 'string' || !UUID.test(before.id)))
      throw new Error('Invalid review cursor.');
    this.maintain();
    const cursorClause = before
      ? ' AND (created_at < ? OR (created_at = ? AND id < ?))'
      : '';
    const params = [this.now()];
    if (before) params.push(before.createdAt,before.createdAt,before.id);
    params.push(limit + 1);
    const rows = this.db.prepare(
      "SELECT * FROM requests WHERE (state IN ('applying','uncertain') OR (state = 'pending' AND expires_at > ?))" +
      cursorClause + " ORDER BY created_at DESC, id DESC LIMIT ?"
    ).all(...params);
    const hasMore = rows.length > limit;
    const items = rows.slice(0,limit);
    const last = items.at(-1);
    return {
      items,
      nextCursor: hasMore && last ? {createdAt:last.created_at,id:last.id} : null,
    };
  }

  confirmUncertain(id) {
    return this.db.prepare(
      "UPDATE requests SET state = 'applied', finished_at = ? WHERE id = ? AND state = 'uncertain'"
    ).run(this.now(),id).changes === 1;
  }

  close() {
    clearInterval(this.maintenanceTimer);
    this.db.close();
  }
}
