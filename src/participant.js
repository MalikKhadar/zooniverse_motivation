/**
 * What this browser remembers about a volunteer between visits: whether they
 * are in the study, which intake questionnaires they answered, and where they
 * are in the current session. For people in the study, the study server knows
 * this too, so they can carry on in another browser (see `sync`). Storage failures (private windows, blocked site data) fall back to
 * memory for the current visit.
 *
 * A session is a run of classifications with no more than `sessionGapMs`
 * between one and the next.
 */

export function randomId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return 'p-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

const blank = () => ({
  id: null, // the pseudonym, from the study server
  // null (not asked yet) | 'enrolled' | 'declined' | 'ineligible' | 'withdrawn'
  status: null,
  consent: null,
  consentSent: false,
  intake: {}, // questionnaire ID → true once answered
  classificationCount: 0,
  session: null, // { number, position, startedAt, lastAt, model }
  checkIn: null, // the check-in still to answer: { surveys: [IDs], after: what it follows }
});

export class Participant {
  constructor({ storageKey, storage, sessionGapMs = 60 * 60 * 1000, clock = () => Date.now() }) {
    this.storageKey = storageKey;
    this.storage = storage;
    this.sessionGapMs = sessionGapMs;
    this.clock = clock;
    this.data = this.load() || blank();
  }

  load() {
    try {
      const saved = JSON.parse(this.storage?.getItem(this.storageKey) || 'null');
      return saved ? { ...blank(), ...saved } : null;
    } catch (_) {
      return null;
    }
  }

  save() {
    try { this.storage?.setItem(this.storageKey, JSON.stringify(this.data)); } catch (_) {}
  }

  reset() {
    try { this.storage?.removeItem(this.storageKey); } catch (_) {}
    this.data = blank();
  }

  /** Takes over answers given before signing in, unless this account has its own. */
  adopt(other) {
    if (this.data.status || !other.data.status) return;
    this.data = other.data;
    if (this.data.status === 'enrolled') {
      // What they classified signed out wasn't part of the study.
      this.data.session = null;
      this.data.classificationCount = 0;
    }
    this.save();
    other.reset();
  }

  get id() { return this.data.id; }
  get status() { return this.data.status; }
  /** Agreed to take part, and has a pseudonym to record answers under. */
  get enrolled() { return this.data.status === 'enrolled' && Boolean(this.data.id); }
  get intake() { return this.data.intake; }
  get classificationCount() { return this.data.classificationCount; }

  enrol(infoSheetVersion) {
    this.data.status = 'enrolled';
    this.data.consent = { info_sheet_version: infoSheetVersion, agreed_at: new Date(this.clock()).toISOString() };
    this.save();
  }

  /** Catches up with what the study server knows, perhaps from another browser. */
  sync({ participant, status, consent, intake = [], last }, { checkInAfter, checkInSurveys = [] } = {}) {
    const { data } = this;
    data.id = participant;
    if (status === 'withdrawn') {
      this.leave('withdrawn');
      return;
    }
    if (status === 'enrolled') {
      data.status = 'enrolled';
      data.consent = consent;
      data.consentSent = true;
    }
    for (const survey of intake) data.intake[survey] = true;
    const lastAt = Date.parse(last?.at);
    if (last?.session && lastAt > (data.session?.lastAt || 0)) {
      const { number, position, started_at: startedAt, model } = last.session;
      data.session = { number, position, startedAt: Date.parse(startedAt), lastAt, model };
      // The other browser may have been closed during the check-in.
      data.checkIn = position === checkInAfter ? {
        surveys: checkInSurveys,
        after: {
          classification_id: last.classification_id,
          classification_number: last.classification_number,
          session: last.session,
        },
      } : null;
    }
    if (data.checkIn && data.checkIn.after.classification_id === last?.classification_id) {
      data.checkIn.surveys = data.checkIn.surveys.filter(survey => !last.check_in?.includes(survey));
    }
    data.classificationCount = Math.max(data.classificationCount, last?.classification_number || 0);
    this.save();
  }

  /** `status` is 'declined', 'ineligible' or 'withdrawn'. Study answers are forgotten. */
  leave(status) {
    this.data.status = status;
    this.data.consent = null;
    this.data.intake = {};
    this.data.checkIn = null;
    this.save();
  }

  consentRecorded() {
    this.data.consentSent = true;
    this.save();
  }

  setIntake(key) {
    this.data.intake[key] = true;
    this.save();
  }

  /**
   * Where the next classification falls: its session, and its position in it.
   * A new session starts at `shownAt`, when its first galaxy came on screen.
   */
  nextPlace(shownAt = this.clock()) {
    this.data = this.load() || this.data; // another tab may have moved on
    const now = this.clock();
    const { session } = this.data;
    if (!session || now - session.lastAt > this.sessionGapMs) {
      return { number: (session?.number || 0) + 1, position: 1, startedAt: shownAt };
    }
    return { number: session.number, position: session.position + 1, startedAt: session.startedAt, model: session.model };
  }

  recordClassification(place = this.nextPlace()) {
    this.data.session = { ...place, lastAt: this.clock() };
    this.data.classificationCount += 1;
    this.save();
  }

  /** Remembers a check-in, so that reloading the page doesn't skip it. */
  startCheckIn(surveys, after) {
    this.data.checkIn = { surveys, after };
    this.save();
  }

  /** What `survey` follows if it is still to be answered in this session, else null. */
  checkInDue(survey) {
    if (this.nextPlace().position === 1) return null; // too long ago
    return this.data.checkIn?.surveys.includes(survey) ? this.data.checkIn.after : null;
  }

  setCheckIn(survey) {
    const { checkIn } = this.data;
    if (checkIn) checkIn.surveys = checkIn.surveys.filter(id => id !== survey);
    this.save();
  }

  /** Where a classification falls in this participant's history. */
  progress(place) {
    return {
      classification_number: this.data.classificationCount + 1,
      session: {
        number: place.number,
        position: place.position,
        started_at: new Date(place.startedAt).toISOString(),
        model: place.model, // the version for the whole session, also for the galaxy without the AI
      },
    };
  }
}
