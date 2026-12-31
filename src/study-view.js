/** The screens around the study: information sheet, eligibility, sign-in, leaving. */

function card(container, html) {
  const section = document.createElement('div');
  section.className = 'survey study-card';
  section.innerHTML = html; // static markup only
  container.replaceChildren(section);
  const heading = section.querySelector('h1, h2');
  if (heading) {
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }
  return section;
}

/**
 * Shows the page at `url` and resolves true to take part, false to just
 * classify. `onSignIn` adds a way past it for people already in the study.
 */
export async function showInfoSheet(container, url, onSignIn) {
  const response = await fetch(url);
  if (!response.ok) throw new Error('The study information sheet could not be loaded.');
  const page = new DOMParser().parseFromString(await response.text(), 'text/html');
  const section = card(container, `
    <div class="info-sheet" id="info-sheet"></div>
    <div class="survey-footer">
      <button type="button" class="secondary-button" id="decline-button">I do not agree to take part, but still want to classify</button>
      <button type="button" class="primary-button" id="consent-button">I agree to take part</button>
    </div>`);
  section.querySelector('#info-sheet').append(...page.querySelector('main').childNodes);
  const copy = document.createElement('p');
  copy.innerHTML = `<a href="${url}" target="_blank" rel="noopener">Open a copy to print or save</a>`;
  section.querySelector('#info-sheet').append(copy);
  if (onSignIn) {
    const known = document.createElement('p');
    known.className = 'already-in';
    known.innerHTML = 'Already taking part? <button type="button" class="link-button" id="already-button">Sign in to carry on</button>';
    section.prepend(known);
    known.querySelector('button').addEventListener('click', onSignIn);
  }
  return new Promise((resolve) => {
    section.querySelector('#consent-button').addEventListener('click', () => resolve(true));
    section.querySelector('#decline-button').addEventListener('click', () => resolve(false));
  });
}

/** Resolves true only if both answers are yes. The answers themselves aren't kept. */
export function askEligibility(container) {
  const question = (name, text) => `
    <fieldset class="likert-item">
      <legend>${text}</legend>
      <div class="likert-options yes-no">
        <label><input type="radio" name="${name}" value="yes" /><span>Yes</span></label>
        <label><input type="radio" name="${name}" value="no" /><span>No</span></label>
      </div>
    </fieldset>`;
  const section = card(container, `
    <form id="eligibility-form">
      <h2>Two quick checks</h2>
      ${question('us', 'Do you currently live in the United States?')}
      ${question('adult', 'Are you at least 18 years old?')}
      <div class="survey-footer">
        <span></span><button type="submit" class="primary-button" disabled>Continue</button>
      </div>
    </form>`);
  const form = section.querySelector('form');
  const answers = () => new FormData(form);
  form.addEventListener('change', () => {
    form.querySelector('[type=submit]').disabled = !(answers().get('us') && answers().get('adult'));
  });
  return new Promise((resolve) => {
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      resolve(answers().get('us') === 'yes' && answers().get('adult') === 'yes');
    });
  });
}

/** Resolves when the volunteer continues without the study. */
export function showIneligible(container) {
  const section = card(container, `
    <h2>You can still classify galaxies</h2>
    <p>The study is only open to adults who live in the United States, so we won’t ask you any
      questions about yourself. Your classifications still help the Galaxy Zoo team.</p>
    <div class="survey-footer"><span></span>
      <button type="button" class="primary-button" id="classify-button">Start classifying</button></div>`);
  return new Promise(resolve => section.querySelector('#classify-button').addEventListener('click', resolve));
}

/** Offers sign-in, which the study needs. Resolves if they'd rather go on without it. */
export function showSignIn(container, onSignIn, { expired = false } = {}) {
  const section = card(container, `
    <h2>${expired ? 'Your sign-in has expired' : 'Sign in to take part'}</h2>
    <p>You need to be signed in to Zooniverse to be in the study. If you don’t have an account, you can make one on the next page.</p>
    <p>You can also classify without signing in. You won’t be asked any questions, and those classifications won’t be part of the study.</p>
    <div class="survey-footer">
      <button type="button" class="secondary-button" id="no-sign-in-button">Continue without signing in</button>
      <button type="button" class="primary-button" id="sign-in-button">Sign in with Zooniverse</button>
    </div>`);
  section.querySelector('#sign-in-button').addEventListener('click', onSignIn);
  return new Promise(resolve => section.querySelector('#no-sign-in-button').addEventListener('click', resolve));
}
