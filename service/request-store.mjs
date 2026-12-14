import { DatabaseSync } from 'node:sqlite';
import { randomUUID, timingSafeEqual } from 'node:crypto';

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
        "notification TEXT NOT NULL CHECK (notification IN ('pending','sent','failed')),",
        'applicant_email TEXT,',
        'email_verification_required INTEGER NOT NULL DEFAULT 0 CHECK (email_verification_required IN (0,1)),',
        'email_verified_at INTEGER,',
        'email_verification_hash TEXT,',
        'email_verification_expires_at INTEGER,',
        'email_verification_sent_at INTEGER,',
        'email_verification_attempts INTEGER NOT NULL DEFAULT 0,',
        'email_verification_sends INTEGER NOT NULL DEFAULT 0,',
        "approval_mode TEXT NOT NULL DEFAULT 'manual' CHECK (approval_mode IN ('manual','automatic'))," ,
        "eligibility_mode TEXT NOT NULL DEFAULT 'manual_review' CHECK (eligibility_mode IN ('manual_review','configured')),",
        "eligibility_status TEXT NOT NULL DEFAULT 'not_required' CHECK (eligibility_status IN ('not_required','pending','eligible','ineligible','failed')),",
        'eligibility_checked_at INTEGER,',
        'eligibility_policy_revision TEXT,',
        'eligibility_generation INTEGER NOT NULL DEFAULT 0',
        ');',
        'CREATE INDEX IF NOT EXISTS request_identity ON requests(realm_id, edition, username_key);',
        'CREATE INDEX IF NOT EXISTS request_created ON requests(created_at);',
      ].join('\n'));
      const columns = this.db.prepare('PRAGMA table_info(requests)').all();
      if (!columns.some(column => column.name === 'finished_at'))
        this.db.exec('ALTER TABLE requests ADD COLUMN finished_at INTEGER');
      const optionalColumns = [
        ['applicant_email','TEXT'],
        ['email_verification_required','INTEGER NOT NULL DEFAULT 0 CHECK (email_verification_required IN (0,1))'],
        ['email_verified_at','INTEGER'],
        ['email_verification_hash','TEXT'],
        ['email_verification_expires_at','INTEGER'],
        ['email_verification_sent_at','INTEGER'],
        ['email_verification_attempts','INTEGER NOT NULL DEFAULT 0'],
        ['email_verification_sends','INTEGER NOT NULL DEFAULT 0'],
        ['approval_mode',"TEXT NOT NULL DEFAULT 'manual' CHECK (approval_mode IN ('manual','automatic'))"],
        ['eligibility_mode',"TEXT NOT NULL DEFAULT 'manual_review' CHECK (eligibility_mode IN ('manual_review','configured'))"],
        ['eligibility_status',"TEXT NOT NULL DEFAULT 'not_required' CHECK (eligibility_status IN ('not_required','pending','eligible','ineligible','failed'))"],
        ['eligibility_checked_at','INTEGER'],
        ['eligibility_policy_revision','TEXT'],
        ['eligibility_generation','INTEGER NOT NULL DEFAULT 0'],
      ];
      for (const [name,definition] of optionalColumns) {
        if (!columns.some(column => column.name === name))
          this.db.exec('ALTER TABLE requests ADD COLUMN ' + name + ' ' + definition);
      }
      // Fail closed for any migrated configured-eligibility rows that lack an explicit evaluation outcome.
      this.db.exec(
        "UPDATE requests SET eligibility_status = 'pending' WHERE eligibility_mode = 'configured' AND eligibility_status = 'not_required'"
      );
      this.db.exec(
        "CREATE INDEX IF NOT EXISTS request_access_review ON requests(state,approval_mode,email_verification_required,email_verified_at,eligibility_mode,eligibility_status,created_at)"
      );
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
    const request = this.validate({
      realmId:input.realmId, edition:input.edition, username:input.username, reason:input.reason,
      ...(input.email !== undefined ? {email:input.email} : {}),
    });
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
      const emailRequired = request.emailVerification === 'required' ? 1 : 0;
      const eligibilityStatus = request.eligibilityMode === 'configured' ? 'pending' : 'not_required';
      this.db.prepare(
        "INSERT INTO requests (id,realm_id,edition,username,username_key,reason,created_at,expires_at,state,notification," +
        "applicant_email,email_verification_required,approval_mode,eligibility_mode,eligibility_status) " +
        "VALUES (?,?,?,?,?,?,?,?,'pending','pending',?,?,?,?,?)"
      ).run(id, request.realmId, request.edition, request.username, usernameKey, request.reason,
        now, now + DAY, emailRequired ? request.email : null, emailRequired, request.approvalMode,
        request.eligibilityMode, eligibilityStatus);
      return { result: 'created', id };
    });
  }

  recordNotification(id, state) {
    if (state !== 'sent' && state !== 'failed') throw new Error('Invalid notification outcome.');
    return this.db.prepare("UPDATE requests SET notification = ? WHERE id = ? AND notification IN ('pending','failed')")
      .run(state, id).changes === 1;
  }

  beginEligibilityEvaluation(id) {
    return this.transaction(() => {
      const now = this.now();
      this.expire(now);
      this.pruneTerminal(now);
      const row = this.get(id);
      if (!row || row.state !== 'pending' || row.eligibility_mode !== 'configured' ||
          (row.email_verification_required === 1 && row.email_verified_at === null)) return null;
      const nextGeneration = row.eligibility_generation + 1;
      const changed = this.db.prepare(
        "UPDATE requests SET eligibility_generation = ? WHERE id = ? AND state = 'pending' " +
        "AND eligibility_mode = 'configured' AND eligibility_generation = ? " +
        "AND (email_verification_required = 0 OR email_verified_at IS NOT NULL)"
      ).run(nextGeneration, id, row.eligibility_generation).changes;
      return changed === 1 ? nextGeneration : null;
    });
  }

  recordEligibility(id, status, policyRevision = null, { generation = null } = {}) {
    if (!['eligible','ineligible','failed'].includes(status))
      throw new Error('Invalid eligibility outcome.');
    if (!Number.isSafeInteger(generation) || generation <= 0)
      throw new Error('Eligibility evaluation generation is required.');
    if (status === 'eligible' && (typeof policyRevision !== 'string' || !policyRevision.trim()))
      throw new Error('Eligibility policy revision is required.');
    const normalizedRevision = typeof policyRevision === 'string' && policyRevision.trim()
      ? policyRevision.trim()
      : null;
    return this.transaction(() => {
      const now = this.now();
      this.expire(now);
      this.pruneTerminal(now);
      const row = this.get(id);
      if (!row || row.state !== 'pending' || row.eligibility_mode !== 'configured' ||
          row.eligibility_generation !== generation ||
          (row.email_verification_required === 1 && row.email_verified_at === null)) return false;
      const nextState = status === 'eligible' ? 'pending' : status === 'ineligible' ? 'rejected' : 'failed';
      const finishedAt = nextState === 'pending' ? null : now;
      return this.db.prepare(
        "UPDATE requests SET eligibility_status = ?, eligibility_checked_at = ?, eligibility_policy_revision = ?, " +
        "state = ?, finished_at = ? WHERE id = ? AND state = 'pending' AND eligibility_mode = 'configured' " +
        "AND eligibility_generation = ? AND (email_verification_required = 0 OR email_verified_at IS NOT NULL)"
      ).run(status, now, normalizedRevision, nextState, finishedAt, id, generation).changes === 1;
    });
  }

  claim(id, { eligibilityPolicyRevision = null, eligibilityGeneration = null } = {}) {
    return this.transaction(() => {
      const now = this.now();
      this.expire(now);
      this.pruneTerminal(now);
      const row = this.get(id);
      if (!row || row.state !== 'pending' ||
          (row.email_verification_required === 1 && row.email_verified_at === null)) return null;
      const request = this.validate({
        realmId:row.realm_id, edition:row.edition, username:row.username, reason:row.reason,
        ...(row.applicant_email ? {email:row.applicant_email} : {}),
      });
      if (request.approvalMode !== row.approval_mode || request.eligibilityMode !== row.eligibility_mode ||
          request.emailVerification !== (row.email_verification_required ? 'required' : 'disabled'))
        return null;
      if (row.eligibility_mode === 'configured') {
        if (row.eligibility_status !== 'eligible' || row.eligibility_checked_at === null ||
            typeof eligibilityPolicyRevision !== 'string' || !eligibilityPolicyRevision.trim() ||
            row.eligibility_policy_revision !== eligibilityPolicyRevision ||
            !Number.isSafeInteger(eligibilityGeneration) || eligibilityGeneration <= 0 ||
            row.eligibility_generation !== eligibilityGeneration)
          return null;
        const changed = this.db.prepare(
          "UPDATE requests SET state = 'applying', finished_at = NULL WHERE id = ? AND state = 'pending' " +
          "AND (email_verification_required = 0 OR email_verified_at IS NOT NULL) " +
          "AND eligibility_mode = 'configured' AND eligibility_status = 'eligible' " +
          "AND eligibility_policy_revision = ? AND eligibility_generation = ?"
        ).run(id, eligibilityPolicyRevision, eligibilityGeneration).changes;
        return changed === 1 ? request : null;
      }
      if (row.eligibility_status !== 'not_required') return null;
      const changed = this.db.prepare(
        "UPDATE requests SET state = 'applying', finished_at = NULL WHERE id = ? AND state = 'pending' " +
        "AND (email_verification_required = 0 OR email_verified_at IS NOT NULL) " +
        "AND eligibility_mode = 'manual_review' AND eligibility_status = 'not_required'"
      ).run(id).changes;
      return changed === 1 ? request : null;
    });
  }

  reject(id, { allowPendingEligibility = false, eligibilityGeneration = null } = {}) {
    return this.transaction(() => {
      const now = this.now();
      this.expire(now);
      this.pruneTerminal(now);
      const row = this.get(id);
      if (!row || row.state !== 'pending' ||
          (row.email_verification_required === 1 && row.email_verified_at === null)) return false;
      if (!allowPendingEligibility && row.eligibility_mode === 'configured' && row.eligibility_status !== 'eligible')
        return false;
      if (eligibilityGeneration !== null) {
        if (!Number.isSafeInteger(eligibilityGeneration) || eligibilityGeneration <= 0 ||
            row.eligibility_generation !== eligibilityGeneration)
          return false;
      }
      const eligibilityClause = allowPendingEligibility
        ? ''
        : " AND ((eligibility_mode = 'manual_review' AND eligibility_status = 'not_required') OR (eligibility_mode = 'configured' AND eligibility_status = 'eligible'))";
      const generationClause = eligibilityGeneration !== null ? ' AND eligibility_generation = ?' : '';
      const params = [now, id];
      if (eligibilityGeneration !== null) params.push(eligibilityGeneration);
      return this.db.prepare(
        "UPDATE requests SET state = 'rejected', finished_at = ? WHERE id = ? AND state = 'pending' " +
        "AND (email_verification_required = 0 OR email_verified_at IS NOT NULL)" + eligibilityClause + generationClause
      ).run(...params).changes === 1;
    });
  }

  failPending(id, { eligibilityGeneration = null } = {}) {
    return this.transaction(() => {
      const now = this.now();
      this.expire(now);
      this.pruneTerminal(now);
      if (eligibilityGeneration !== null) {
        if (!Number.isSafeInteger(eligibilityGeneration) || eligibilityGeneration <= 0)
          return false;
        return this.db.prepare(
          "UPDATE requests SET state = 'failed', finished_at = ? WHERE id = ? AND state = 'pending' AND eligibility_generation = ?"
        ).run(now, id, eligibilityGeneration).changes === 1;
      }
      return this.db.prepare(
        "UPDATE requests SET state = 'failed', finished_at = ? WHERE id = ? AND state = 'pending'"
      ).run(now, id).changes === 1;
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
      "SELECT * FROM requests WHERE (state IN ('applying','uncertain') OR " +
      "(state = 'pending' AND approval_mode = 'manual' AND expires_at > ? " +
      "AND (email_verification_required = 0 OR email_verified_at IS NOT NULL) " +
      "AND ((eligibility_mode = 'manual_review' AND eligibility_status = 'not_required') " +
      "OR (eligibility_mode = 'configured' AND eligibility_status = 'eligible'))))" +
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

  issueEmailVerification(id,email,hash,now) {
    return this.transaction(() => {
      const row = this.get(id);
      if (!row || row.state !== 'pending' || row.email_verification_required !== 1 ||
          row.email_verified_at !== null || row.applicant_email !== email) return 'unavailable';
      if (row.expires_at <= now) {
        this.db.prepare("UPDATE requests SET state = 'expired', finished_at = ? WHERE id = ? AND state = 'pending'").run(now,id);
        return 'expired';
      }
      if (row.email_verification_sends >= 3) return 'rate_limited';
      if (row.email_verification_sent_at !== null && now - row.email_verification_sent_at < 60_000)
        return 'cooldown';
      const changed = this.db.prepare(
        "UPDATE requests SET email_verification_hash = ?, email_verification_expires_at = ?, " +
        "email_verification_sent_at = ?, email_verification_attempts = 0, " +
        "email_verification_sends = email_verification_sends + 1 " +
        "WHERE id = ? AND state = 'pending' AND email_verification_required = 1 " +
        "AND email_verified_at IS NULL AND email_verification_sends < 3"
      ).run(hash,now + 600_000,now,id).changes;
      return changed === 1 ? 'issued' : 'unavailable';
    });
  }

  verifyEmailVerification(id,hash,now = this.now()) {
    return this.transaction(() => {
      const row = this.get(id);
      if (!row || row.state !== 'pending' || row.email_verification_required !== 1) return 'unavailable';
      if (row.email_verified_at !== null) return 'already_verified';
      if (!row.email_verification_hash) return 'unavailable';
      if (row.expires_at <= now) {
        this.db.prepare("UPDATE requests SET state = 'expired', finished_at = ? WHERE id = ? AND state = 'pending'").run(now,id);
        return 'expired';
      }
      if (row.email_verification_expires_at === null || row.email_verification_expires_at <= now)
        return 'expired';
      if (row.email_verification_attempts >= 5) return 'locked';
      const expected = Buffer.from(row.email_verification_hash,'hex');
      const actual = Buffer.from(hash,'hex');
      const valid = expected.length === actual.length && timingSafeEqual(expected,actual);
      if (!valid) {
        const attempts = row.email_verification_attempts + 1;
        this.db.prepare('UPDATE requests SET email_verification_attempts = ? WHERE id = ? AND state = ?')
          .run(attempts,id,'pending');
        return attempts >= 5 ? 'locked' : 'invalid';
      }
      this.db.prepare(
        "UPDATE requests SET email_verified_at = ?, email_verification_hash = NULL, " +
        "email_verification_expires_at = NULL WHERE id = ? AND state = 'pending' AND email_verified_at IS NULL"
      ).run(now,id);
      return 'verified';
    });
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
