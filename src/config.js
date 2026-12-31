/**
 * Everything a project team is expected to change lives here. URL parameters
 * override the matching fields at runtime (see README → "URL parameters").
 */
export const CONFIG = {
  title: 'Second Look',

  // Leave projectId empty to run against the bundled demo subjects.
  projectId: '',
  workflowId: '',
  // The workflow holding the expert-labelled galaxies. The first classification
  // of every session comes from here, without the AI. It needs the same task.
  goldWorkflowId: '',
  environment: 'production', // 'production' | 'staging'

  subjectBatchSize: 10,

  // Register an OAuth application on Panoptes with this page's URL as the
  // redirect URI and paste its client ID here. The study needs it, because only
  // people who are signed in can take part.
  oauthClientId: 'dHkKLldnnhx-BPCCJt8dRm4apP7hC2jsVUF9hH6JD5k',

  // The workflow needs one single-answer question task whose answers are the
  // classes below, in the same order. The annotation value is the index of the
  // class the volunteer submits.
  task: {
    key: 'T0',
  },

  // How explanations are offered:
  //   'on-request' – a "Why?" button reveals the explanation (default)
  //   'always'     – the explanation is open from the start
  //   'never'      – no explanation, accept/reject only (control condition)
  explanationMode: 'on-request',

  // The study (questionnaires are in src/surveys.js).
  study: {
    // The study server, e.g. 'https://host/study' (see server/). It has the AI's
    // answers, so only the demo works without it. Nobody is asked to join the
    // study without oauthClientId.
    serverUrl: 'https://cse-secondlookapi-prd-web-01.oit.umn.edu/study',
    infoSheet: 'information-sheet.html',
    infoSheetVersion: '1',  // stored with each participant's agreement; raise it when the sheet changes
    sessionGapMinutes: 60,  // a longer gap than this starts a new session
    checkInAfter: 3,        // needs and motivation questionnaires after this many classifications in a session
  },

  // The fields of the model's answer for a galaxy, in the study server's files
  // and in the demo subjects.
  metadataKeys: {
    label: '#ai_label',
    confidence: '#ai_confidence',
    probabilities: '#ai_probabilities',
    saliency: '#ai_saliency',
    examples: '#ai_examples',
    model: '#ai_model',
  },

  // The classes the model chooses between, keyed by the raw model label, in
  // the order of the workflow's answers: a display name and a silhouette (any
  // single-colour SVG or transparent PNG, tinted to match the theme). Subjects
  // whose AI label is not listed here are skipped.
  classes: {
    onearm: { name: 'One arm', icon: 'assets/classes/onearm.png' },
    twoarm: { name: 'Two arms', icon: 'assets/classes/twoarm.png' },
    ring: { name: 'Ring', icon: 'assets/classes/ring.png' },
    shell: { name: 'Shell', icon: 'assets/classes/shell.png' },
    stream: { name: 'Stream', icon: 'assets/classes/stream.png' }, // includes long tails
    lens: { name: 'Lens', icon: 'assets/classes/lens.svg' },
  },

  // Written to classification metadata so exports can tell this front end apart.
  source: 'second-look',

  links: {
    privacyPolicy: 'https://www.zooniverse.org/privacy',
  },
};

export const LABEL_NAMES = Object.fromEntries(
  Object.entries(CONFIG.classes).map(([label, { name }]) => [label, name]),
);

export const CLASS_LABELS = Object.keys(CONFIG.classes);
