/**
 * Sends study records (consent, questionnaires, behaviour) to the study server;
 * see server/. They never go to Zooniverse. A record stays in this browser until
 * the server confirms it, so an outage delays data instead of losing it. Records
 * carry an ID, so sending one twice stores it once.
 */

import { randomId } from './participant.js';

/**
 * Asks the study server who this Zooniverse account is in the study: their
 * pseudonym, and how far they have got. Throws if it can't be reached.
 */
export async function fetchStudyState(serverUrl, token, fetchImpl = (...args) => window.fetch(...args)) {
  const response = await fetchImpl(`${serverUrl}/me`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}` }, credentials: 'omit',
  });
  if (!response.ok) throw new Error(`The study server answered ${response.status}.`);
  return response.json();
}

export class StudyLog {
  constructor({ serverUrl, storageKey, storage, fetchImpl, clock = () => Date.now() }) {
    this.url = serverUrl ? `${serverUrl}/records` : '';
    this.storageKey = storageKey;
    this.storage = storage;
    this.fetch = fetchImpl || ((...args) => window.fetch(...args));
    this.clock = clock;
    this.memory = []; // used when storage isn't available
    this.sending = null;
  }

  get pending() {
    try {
      const saved = this.storage?.getItem(this.storageKey);
      return saved ? JSON.parse(saved) : this.memory;
    } catch (_) {
      return this.memory;
    }
  }

  set pending(records) {
    this.memory = records;
    try { this.storage?.setItem(this.storageKey, JSON.stringify(records)); } catch (_) {}
  }

  /** `type` is 'consent', 'intake', 'classification', 'check_in' or 'withdrawal'. */
  add(type, participant, data = {}) {
    const record = {
      id: randomId(), participant, type, created_at: new Date(this.clock()).toISOString(), data,
    };
    if (!this.url) return record; // demo mode
    this.pending = [...this.pending, record];
    this.flush();
    return record;
  }

  /** Sends what is waiting. Never throws: whatever fails is tried again later. */
  flush() {
    this.sending ||= this.send().finally(() => { this.sending = null; });
    return this.sending;
  }

  async send() {
    const tried = new Set();
    let record;
    while (this.url && (record = this.pending.find(r => !tried.has(r.id)))) {
      tried.add(record.id);
      let response;
      try {
        response = await this.fetch(this.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'omit',
          body: JSON.stringify(record),
        });
      } catch (err) {
        console.warn('The study server could not be reached; will retry.', err);
        return;
      }
      if (response.ok) {
        this.pending = this.pending.filter(r => r.id !== record.id);
      } else {
        console.warn(`The study server answered ${response.status}; will retry.`);
      }
    }
  }
}
