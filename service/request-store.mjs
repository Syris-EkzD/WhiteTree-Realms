import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

const TEN_MINUTES = 600_000;
const DAY = 86_400_000;

// Internal persistence boundary only. No listener, mail transport, AMP client or credentials.
// Caller must authenticate the administrator before invoking decision methods.
export class RequestStore {
  constructor(path, validate, now = Date.now) {
    this.db = new DatabaseSync(path);
    this.validate = validate;
    this.now = now;
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS requests (
        id TEXT PRIMARY KEY,
        realm_id TEXT NOT NULL,
        edition TEXT NOT NULL,
        username TEXT NOT NULL,
        username_key TEXT NOT NULL,
        reason TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('pending','rejected','applying','applied','failed','uncertain','expired')),
        notification TEXT NOT NULL CHECK (notification IN ('pending','sent','failed'))
      );
      CREATE INDEX IF NOT EXISTS request_identity ON requests(realm_id, edition, username_key);
      CREATE INDEX IF NOT EXISTS request_created ON requests(created_at);
    `);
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
    this.db.prepare("UPDATE requests SET state = 'expired' WHERE state = 'pending' AND expires_at <= ?").run(now);
  }

  submit(input) {
    const request = this.validate(input);
    return this.transaction(() => {
      const now = this.now();
      this.expire(now);
      const usernameKey = request.username.toLowerCase();
      const duplicate = this.db.prepare(`
        SELECT id FROM requests WHERE realm_id = ? AND edition = ? AND username_key = ?
          AND state IN ('pending','applying','uncertain') LIMIT 1
      `).get(request.realmId, request.edition, usernameKey);
      if (duplicate) return { result: 'duplicate' };
      const recent = this.db.prepare('SELECT COUNT(*) AS count FROM requests WHERE created_at > ?');
      if (recent.get(now - TEN_MINUTES).count >= 10 || recent.get(now - DAY).count >= 50)
        return { result: 'rate_limited' };
      const id = randomUUID();
      this.db.prepare(`
        INSERT INTO requests (id,realm_id,edition,username,username_key,reason,created_at,expires_at,state,notification)
        VALUES (?,?,?,?,?,?,?,?,'pending','pending')
      `).run(id, request.realmId, request.edition, request.username, usernameKey, request.reason, now, now + DAY);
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
      const row = this.get(id);
      if (!row || row.state !== 'pending') return null;
      // Re-evaluate current realm/edition policy at the decision boundary.
      const request = this.validate({realmId:row.realm_id, edition:row.edition, username:row.username, reason:row.reason});
      const changed = this.db.prepare("UPDATE requests SET state = 'applying' WHERE id = ? AND state = 'pending'").run(id).changes;
      return changed === 1 ? request : null;
    });
  }

  reject(id) {
    return this.transaction(() => {
      this.expire(this.now());
      return this.db.prepare("UPDATE requests SET state = 'rejected' WHERE id = ? AND state = 'pending'").run(id).changes === 1;
    });
  }

  finish(id, state) {
    if (!['applied','failed','uncertain'].includes(state)) throw new Error('Invalid execution outcome.');
    return this.db.prepare("UPDATE requests SET state = ? WHERE id = ? AND state = 'applying'").run(state,id).changes === 1;
  }

  // On single-service startup, interrupted operations need reconciliation, never blind replay.
  recoverInterrupted() {
    return this.db.prepare("UPDATE requests SET state = 'uncertain' WHERE state = 'applying'").run().changes;
  }

  listReviewable({before = null, limit = 100} = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new Error('Review page limit must be between 1 and 100.');
    if (before && (!Number.isSafeInteger(before.createdAt) ||
        typeof before.id !== 'string' || !new RegExp('^' + '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' + '

  confirmUncertain(id) {
    return this.db.prepare("UPDATE requests SET state = 'applied' WHERE id = ? AND state = 'uncertain'").run(id).changes === 1;
  }

  close() { this.db.close(); }
}
).test(before.id)))
      throw new Error('Invalid review cursor.');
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
    return this.db.prepare("UPDATE requests SET state = 'applied' WHERE id = ? AND state = 'uncertain'").run(id).changes === 1;
  }

  close() { this.db.close(); }
}
