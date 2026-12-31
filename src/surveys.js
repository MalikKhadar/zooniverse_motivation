/**
 * Questionnaire definitions.
 *
 * Each survey is a set of Likert items on one shared scale. `subscale` says
 * which items belong together, for the analysis. Only the raw answers are saved;
 * nothing is scored here. No item is reverse-keyed.
 */

/**
 * AI Attitude Scale (AIAS-4; Grassini, 2023, doi:10.3389/fpsyg.2023.1191628),
 * asked once on joining the study. Published wording and 10-point scale.
 */
export const AIAS4_SURVEY = {
  id: 'aias4',
  version: '1',
  title: 'Your views on AI',
  intro: 'A few quick questions about artificial intelligence (AI) in general. There are no right or wrong answers.',
  stem: 'How much do you agree with each statement?',
  scale: { min: 1, max: 10, anchors: { 1: 'Not at all', 10: 'Completely agree' } },
  items: [
    { id: 'life', text: 'I believe that AI will improve my life.', subscale: 'attitude' },
    { id: 'work', text: 'I believe that AI will improve my work.', subscale: 'attitude' },
    { id: 'future_use', text: 'I think I will use AI technology in the future.', subscale: 'attitude' },
    { id: 'humanity', text: 'I think AI technology is positive for humanity.', subscale: 'attitude' },
  ],
};

/**
 * The kinds of explanation the interface can show. `familiarity` describes one
 * to someone who hasn't seen the interface yet; `followUp` names it to someone
 * who has just used it.
 */
export const EXPLANATION_TYPES = {
  saliency: {
    familiarity: 'Heat maps: colors over an image that show which parts mattered most to the AI.',
    followUp: 'The heat map showing which areas counted towards the AI\'s answer',
  },
  probabilities: {
    familiarity: 'Confidence scores: how sure the AI is of each possible answer.',
    followUp: 'The scores showing how sure the AI was',
  },
  examples: {
    familiarity: 'Similar examples: images the AI learned from that look most like this one, to compare.',
    followUp: 'The similar galaxies from the classes you opened',
  },
};

/** Familiarity with each kind of explanation, asked once after the AIAS-4. */
export const FAMILIARITY_SURVEY = {
  id: 'explanation_familiarity',
  version: '2',
  title: 'Explanations from AI',
  intro: 'AI systems can explain their answers in different ways. You may not have seen any of these before, and that’s fine.',
  stem: 'How familiar are you with each kind of explanation?',
  scale: {
    min: 1,
    max: 5,
    anchors: {
      1: 'Not at all familiar',
      2: 'Slightly familiar',
      3: 'Somewhat familiar',
      4: 'Moderately familiar',
      5: 'Extremely familiar',
    },
  },
  items: Object.entries(EXPLANATION_TYPES)
    .map(([id, { familiarity }]) => ({ id, text: familiarity, subscale: id })),
};

/** Asked after a decision, about the kinds of explanation viewed for that subject. */
export function followUpSurvey(viewed) {
  return {
    id: 'explanation_influence',
    version: '2',
    title: 'About the explanations you just saw',
    intro: 'Thinking about the galaxy you just classified:',
    stem: 'To what extent did this explanation inform your classification?',
    scale: {
      min: 1,
      max: 5,
      anchors: {
        1: 'Not at all',
        2: 'To a small extent',
        3: 'To a moderate extent',
        4: 'To a large extent',
        5: 'To a very large extent',
      },
    },
    items: viewed.map(id => ({ id, text: EXPLANATION_TYPES[id].followUp, subscale: id })),
  };
}

/**
 * Basic psychological needs, asked once per session.
 * Adapted from the single-item measures of autonomy, competence and
 * relatedness, reworded to refer to the classifications the volunteer has just
 * done (past tense, as in the Zooniverse adaptation of the BPNSFS items).
 */
export const NEEDS_SURVEY = {
  id: 'needs',
  version: '1',
  title: 'Quick check-in',
  intro: 'Thinking about the classifications you have just done, how much do you agree or disagree with each statement?',
  stem: 'While classifying…',
  scale: {
    min: 1,
    max: 7,
    anchors: {
      1: 'Very strongly disagree',
      2: 'Strongly disagree',
      3: 'Disagree',
      4: 'Neither disagree nor agree',
      5: 'Agree',
      6: 'Strongly agree',
      7: 'Very strongly agree',
    },
  },
  items: [
    { id: 'autonomy', text: 'I was able to do things that I really wanted and valued.', subscale: 'autonomy' },
    { id: 'competence', text: 'I was able to do things well and achieve my goals.', subscale: 'competence' },
    { id: 'relatedness', text: 'I felt close and connected with other people.', subscale: 'relatedness' },
  ],
};

/**
 * Situational Motivation Scale (SIMS; Guay, Vallerand & Blanchard, 2000), the
 * full 16 items in their published order and wording, asked after the needs
 * check-in. Items as reprinted in Standage et al. (2003).
 */
export const SIMS_SURVEY = {
  id: 'sims',
  version: '1',
  title: 'Why you’re classifying',
  intro: 'Read each item carefully. Pick the number that best describes the reason why you are currently ' +
    'engaged in this activity, classifying galaxies.',
  stem: 'Why are you currently engaged in this activity?',
  scale: {
    min: 1,
    max: 7,
    anchors: {
      1: 'Corresponds not at all',
      2: 'Corresponds a very little',
      3: 'Corresponds a little',
      4: 'Corresponds moderately',
      5: 'Corresponds enough',
      6: 'Corresponds a lot',
      7: 'Corresponds exactly',
    },
  },
  items: [
    ['Because I think that this activity is interesting.', 'intrinsic'],
    ['Because I am doing it for my own good.', 'identified'],
    ['Because I am supposed to do it.', 'external'],
    ['There may be good reasons to do this activity, but personally I don’t see any.', 'amotivation'],
    ['Because I think that this activity is pleasant.', 'intrinsic'],
    ['Because I think this activity is good for me.', 'identified'],
    ['Because it is something that I have to do.', 'external'],
    ['I do this activity but I am not sure if it is worth it.', 'amotivation'],
    ['Because this activity is fun.', 'intrinsic'],
    ['By personal decision.', 'identified'],
    ['Because I don’t have any choice.', 'external'],
    ['I don’t know; I don’t see what the activity brings me.', 'amotivation'],
    ['Because I feel good when doing this activity.', 'intrinsic'],
    ['Because I believe this activity is important for me.', 'identified'],
    ['Because I feel that I have to do it.', 'external'],
    ['I do this activity, but I am not sure it is a good thing to pursue it.', 'amotivation'],
  ].map(([text, subscale], index) => ({ id: `sims_${index + 1}`, text, subscale })),
};

export function isComplete(survey, responses) {
  return survey.items.every(item => Number.isInteger(responses[item.id]));
}
